import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Edit3,
  X,
  Image as ImageIcon,
  Upload,
  Sparkles,
  Plus,
  Save,
  Calendar,
  CheckCircle2,
  EyeOff,
  Loader2,
  Undo2,
  Check,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import {
  AI_GENERATION_TIMEOUT_MS,
  SPORTS,
  EDITORIAL_CATEGORIES,
  COVER_TEMPLATES,
  SPORT_META,
  ORIGIN_META,
  STATUS_META,
  getAdminAuthHeaders,
  extractApiError,
  resolveNewsCoverFallback,
  resolveNewsThumbnailUrl,
  parseSectionsFromMarkdown,
  stripVietnameseAccents,
  isValidInternalUrl,
  normalizeArticle,
  normalizeAuditResult,
  recomputeAuditSummaryAfterLocalFilter,
  getDefaultCtaForSport,
  applyAuditIssueFix,
  applyBulkClearFixes,
  isIssueAutoFixable,
  buildStage3AuditContextFields,
  computeLengthStatus,
  pickSectionsToExtend,
  buildExtendSectionInstruction,
  countVietnameseWords,
  toDatetimeLocalValue,
  fromDatetimeLocalValue,
} from './newsroomShared';
import HybridSectionEditor, { GoogleAuditInspectorPanel, ZenInlineIssueStrip } from './HybridSectionEditor';

const MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024;

export default function NewsroomEditorModal({
  article,
  thumbVersion = 0,
  onClose,
  onSaved,
  onCoverUpdated,
  notify,
}) {
  const [form, setForm] = useState(null);
  const [currentThumbUrl, setCurrentThumbUrl] = useState('');
  const [currentTemplate, setCurrentTemplate] = useState('');
  const [localCacheBust, setLocalCacheBust] = useState(thumbVersion);
  const [coverError, setCoverError] = useState(false);

  const [audit, setAudit] = useState(null);
  const [auditing, setAuditing] = useState(false);
  const [deepAuditing, setDeepAuditing] = useState(false);
  const [optimizingAi, setOptimizingAi] = useState(false);
  const [rewritingSectionIdx, setRewritingSectionIdx] = useState(null);
  const [extendingArticle, setExtendingArticle] = useState(false);
  const [extendProgressText, setExtendProgressText] = useState('');
  const [ignoredIssueIds, setIgnoredIssueIds] = useState(() => new Set());
  const [undoStack, setUndoStack] = useState([]);
  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [flashField, setFlashField] = useState('');

  const [savingAction, setSavingAction] = useState('');
  const [uploadingCover, setUploadingCover] = useState(false);
  const [rerenderingTpl, setRerenderingTpl] = useState('');

  const fileInputRef = useRef(null);
  const leftPaneRef = useRef(null);
  const auditSeqRef = useRef(0);
  const skipNextAuditRef = useRef(false);
  const focusKeywordTouchedRef = useRef(false);
  const flashTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!article) {
      setForm(null);
      setAudit(null);
      setUndoStack([]);
      setIgnoredIssueIds(new Set());
      return;
    }
    const bullets = Array.isArray(article.summary_bullets) ? [...article.summary_bullets] : [];
    while (bullets.length < 3) bullets.push('');

    let sections = Array.isArray(article.sections) ? article.sections.map((s) => ({ ...s })) : [];
    if (sections.length === 0 && article.digest_content) {
      sections = parseSectionsFromMarkdown(article.digest_content);
    }
    if (sections.length === 0) {
      sections = [{ heading: '', body: '' }];
    }

    setForm({
      title: article.title || '',
      sport_type: article.sport_type || 'Thể thao chung',
      category: article.category || 'Cẩm nang kỹ thuật',
      focus_keyword: article.focus_keyword || '',
      summary_bullets: bullets.slice(0, 3),
      sections,
      court_tip: article.court_tip || article.practical_tip || '',
      cta_label: article.cta_label || '',
      cta_url: article.cta_url || '',
      expires_at_local: toDatetimeLocalValue(article.expires_at),
      scheduled_publish_at_local: toDatetimeLocalValue(article.scheduled_publish_at),
      is_pinned: Boolean(article.is_pinned),
      fact_brief: Array.isArray(article.fact_brief) ? article.fact_brief : [],
      topic_intent: article.topic_intent || '',
      allow_score_claims: article.allow_score_claims,
      mandatory_points: Array.isArray(article.mandatory_points) ? article.mandatory_points : [],
      match_facts: article.match_facts || null,
    });
    focusKeywordTouchedRef.current = Boolean(String(article.focus_keyword || '').trim());
    setCurrentThumbUrl(article.thumbnail_url || '');
    setCurrentTemplate(article.cover_template || '');
    setLocalCacheBust(thumbVersion || 0);
    setCoverError(false);
    setAudit(null);
    setUndoStack([]);
    setIgnoredIssueIds(new Set());
    setActiveSectionIdx(0);
    setFlashField('');
    setRewritingSectionIdx(null);
    setExtendingArticle(false);
    setExtendProgressText('');
  }, [article, thumbVersion]);

  const busy =
    Boolean(savingAction) ||
    uploadingCover ||
    Boolean(rerenderingTpl) ||
    deepAuditing ||
    optimizingAi ||
    extendingArticle ||
    rewritingSectionIdx !== null;

  const handleCloseSafe = useCallback(() => {
    if (busy) return;
    onClose?.();
  }, [busy, onClose]);

  useEffect(() => {
    if (!article) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') handleCloseSafe();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [article, handleCloseSafe]);

  const autoRerenderModalCoverForTitle = useCallback(
    async (nextForm) => {
      if (!nextForm || currentTemplate === 'custom_upload') return;
      const cleanTitle = String(nextForm.title || '').trim();
      if (cleanTitle.length < 4) return;
      setRerenderingTpl(currentTemplate || 'AUTO');
      try {
        const res = await apiClient.post(
          '/api/admin/news/rerender-cover',
          {
            title: cleanTitle,
            sport_type: nextForm.sport_type,
            category: nextForm.category,
            cover_template:
              currentTemplate && currentTemplate !== 'custom_upload' ? currentTemplate : 'AUTO',
            current_template:
              currentTemplate && currentTemplate !== 'AUTO' && currentTemplate !== 'custom_upload'
                ? currentTemplate
                : undefined,
            article_id: article?.id || undefined,
          },
          { headers: getAdminAuthHeaders(), timeout: 25000 }
        );
        const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url || currentThumbUrl;
        const nextTpl = res.data?.cover_template || res.data?.article?.cover_template || currentTemplate;
        const ver = Date.now();
        setCurrentThumbUrl(nextUrl);
        if (nextTpl) setCurrentTemplate(nextTpl);
        setLocalCacheBust(ver);
        setCoverError(false);
        if (article?.id && nextUrl) {
          onCoverUpdated?.(article.id, nextUrl, nextTpl, ver);
        }
      } catch {
        // Keep current cover preview if rerender-cover temporarily fails
      } finally {
        setRerenderingTpl('');
      }
    },
    [article?.id, currentTemplate, currentThumbUrl, onCoverUpdated]
  );

  const runModalAudit = useCallback(
    async (targetForm, mode = 'FAST_CPU', { silent = true } = {}) => {
      if (!targetForm) return null;
      const hasBody =
        String(targetForm.title || '').trim().length >= 4 ||
        (targetForm.sections || []).some((s) => String(s?.body || '').trim().length >= 12);
      if (!hasBody) return null;

      const seq = ++auditSeqRef.current;
      if (mode === 'DEEP_AI') setDeepAuditing(true);
      else if (mode === 'AI_OPTIMIZE') setOptimizingAi(true);
      else setAuditing(true);

      const cleanFocusKw = String(targetForm.focus_keyword || '').trim();
      const focusIsOnlySport =
        cleanFocusKw &&
        stripVietnameseAccents(cleanFocusKw) === stripVietnameseAccents(targetForm.sport_type);
      const outgoingFocusKw =
        cleanFocusKw && !(focusIsOnlySport && String(targetForm.title || '').trim())
          ? cleanFocusKw
          : undefined;
      const stage3Ctx = buildStage3AuditContextFields({
        lockedFacts: targetForm.fact_brief || [],
        topicIntent: targetForm.topic_intent,
        allowScoreClaims: targetForm.allow_score_claims,
        mandatoryPoints: targetForm.mandatory_points,
        matchFacts: targetForm.match_facts,
      });

      try {
        const res = await apiClient.post(
          '/api/admin/news/audit-content',
          {
            title: targetForm.title,
            sport_type: targetForm.sport_type,
            category: targetForm.category,
            focus_keyword: outgoingFocusKw,
            summary_bullets: targetForm.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean),
            sections: targetForm.sections.map((s) => ({
              heading: String(s?.heading || '').trim(),
              body: String(s?.body || '').trim(),
            })),
            court_tip: targetForm.court_tip,
            cta_label: targetForm.cta_label,
            cta_url: targetForm.cta_url,
            ...stage3Ctx,
            length: audit?.length_preset || 'standard',
            mode,
            exclude_slug: article?.slug || undefined,
          },
          {
            headers: getAdminAuthHeaders(),
            timeout: mode === 'FAST_CPU' ? 20000 : AI_GENERATION_TIMEOUT_MS,
          }
        );

        if (seq !== auditSeqRef.current && mode === 'FAST_CPU') return null;
        const normalized = normalizeAuditResult(res.data, targetForm);
        if (normalized) {
          setAudit(normalized);
          const syncedKw = normalized.effective_focus_keyword || normalized.measured_focus_keyword;
          const syncedIsOnlySport =
            syncedKw &&
            stripVietnameseAccents(syncedKw) === stripVietnameseAccents(targetForm.sport_type);
          if (
            mode === 'FAST_CPU' &&
            syncedKw &&
            !(syncedIsOnlySport && String(targetForm.title || '').trim()) &&
            !focusKeywordTouchedRef.current &&
            syncedKw !== String(targetForm.focus_keyword || '').trim()
          ) {
            skipNextAuditRef.current = true;
            setForm((prev) =>
              prev && !focusKeywordTouchedRef.current
                ? { ...prev, focus_keyword: syncedKw }
                : prev
            );
          }
        }

        if (mode === 'AI_OPTIMIZE' && res.data?.optimized_draft) {
          const opt = res.data.optimized_draft;
          setUndoStack((prev) => [...prev.slice(-14), { form: targetForm, audit }]);
          skipNextAuditRef.current = true;
          const nextBullets = Array.isArray(opt.summary_bullets)
            ? [...opt.summary_bullets.map((b) => String(b || '').trim()), '', '', ''].slice(0, 3)
            : targetForm.summary_bullets;
          const nextSections =
            Array.isArray(opt.sections) && opt.sections.length > 0
              ? opt.sections.map((s) => ({ heading: String(s?.heading || ''), body: String(s?.body || '') }))
              : targetForm.sections;
          const nextTitle = opt.title ?? targetForm.title;
          const optimizedForm = {
            ...targetForm,
            title: nextTitle,
            summary_bullets: nextBullets,
            sections: nextSections,
            court_tip: opt.court_tip ?? targetForm.court_tip,
            cta_label: opt.cta_label ?? targetForm.cta_label,
            cta_url: opt.cta_url && isValidInternalUrl(opt.cta_url) ? opt.cta_url : targetForm.cta_url,
          };
          setForm(optimizedForm);
          if (String(nextTitle || '').trim() !== String(targetForm.title || '').trim()) {
            void autoRerenderModalCoverForTitle(optimizedForm);
          }
          notify?.(
            'success',
            `✨ AI đã tự động tối ưu bài viết đạt ${normalized?.google_readiness_score ?? 90}/100!`
          );
          return normalized;
        }

        if (!silent && normalized) {
          notify?.(
            'success',
            mode === 'DEEP_AI'
              ? `🪄 AI Rà Soát Sâu hoàn tất: ${normalized.google_readiness_score}/100.`
              : `🔍 Quét nhanh CPU (${normalized.elapsed_ms || 0}ms): ${normalized.google_readiness_score}/100.`
          );
        }
        return normalized;
      } catch (err) {
        if (!silent) {
          notify?.('error', extractApiError(err, 'Không thể kiểm định chuẩn Google News lúc này.'));
        }
        return null;
      } finally {
        if (mode === 'DEEP_AI') setDeepAuditing(false);
        else if (mode === 'AI_OPTIMIZE') setOptimizingAi(false);
        else setAuditing(false);
      }
    },
    [article?.slug, audit, autoRerenderModalCoverForTitle, notify]
  );

  const modalAuditFingerprint = useMemo(() => {
    if (!form) return '';
    return JSON.stringify({
      t: form.title,
      fk: form.focus_keyword,
      sp: form.sport_type,
      c: form.category,
      b: form.summary_bullets,
      s: form.sections,
      tip: form.court_tip,
      ctal: form.cta_label,
      cta: form.cta_url,
    });
  }, [form]);

  useEffect(() => {
    if (!form || !modalAuditFingerprint) return undefined;
    if (skipNextAuditRef.current) {
      skipNextAuditRef.current = false;
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void runModalAudit(form, 'FAST_CPU', { silent: true });
    }, 450);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalAuditFingerprint]);

  const handleSelectIssueField = useCallback((field) => {
    if (!field || !leftPaneRef.current) return;
    const normalizedField =
      field === 'cta_label' || field === 'cta_url'
        ? 'cta'
        : /^section_\d+$/.test(field)
          ? `${field}_body`
          : field;
    const secM = normalizedField.match(/^section_(\d+)/);
    if (secM) setActiveSectionIdx(Number(secM[1]));

    const el =
      leftPaneRef.current.querySelector(`[data-audit-field="${normalizedField}"]`) ||
      leftPaneRef.current.querySelector(`[data-audit-field="${field}"]`) ||
      (normalizedField === 'cta'
        ? leftPaneRef.current.querySelector('[data-audit-field="cta_url"]')
        : null);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setFlashField(normalizedField);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashField(''), 1800);
  }, []);

  const handleApplyFix = useCallback(
    (issue) => {
      if (!form || !issue) return;
      const { changed, nextDraft } = applyAuditIssueFix(form, issue);
      if (!changed) return;
      const titleModified = String(nextDraft.title || '').trim() !== String(form.title || '').trim();
      setUndoStack((prev) => [...prev.slice(-14), { form, audit }]);
      skipNextAuditRef.current = true;
      setForm(nextDraft);
      const id = issue.issue_id || issue.id;
      const fixedField = String(issue.target_field || issue.field || '');
      const clearedAllCta =
        fixedField === 'cta' ||
        ((fixedField === 'cta_label' || fixedField === 'cta_url') && Boolean(issue.recommended_cta));
      setAudit((prev) =>
        prev
          ? recomputeAuditSummaryAfterLocalFilter(
              prev,
              prev.issues.filter((i) => {
                if ((i.issue_id || i.id) === id) return false;
                if (clearedAllCta) {
                  const f = String(i.target_field || i.field || '');
                  if (f === 'cta' || f === 'cta_label' || f === 'cta_url') return false;
                }
                return true;
              })
            )
          : prev
      );
      notify?.('success', `✓ Đã sửa nhanh: ${issue.reason || issue.badge_label}`);
      if (titleModified) {
        void autoRerenderModalCoverForTitle(nextDraft);
      }
      void runModalAudit(nextDraft, 'FAST_CPU', { silent: true });
    },
    [form, audit, autoRerenderModalCoverForTitle, notify, runModalAudit]
  );

  const handleApplyFixList = useCallback(
    (targetIssues, successLabel = '') => {
      if (!form) return;
      const fixable = (Array.isArray(targetIssues) ? targetIssues : []).filter(isIssueAutoFixable);
      if (fixable.length === 0) return;
      let working = form;
      let count = 0;
      for (const iss of fixable) {
        const res = applyAuditIssueFix(working, iss);
        if (res.changed) {
          working = res.nextDraft;
          count += 1;
        }
      }
      if (count === 0) return;
      const titleModified = String(working.title || '').trim() !== String(form.title || '').trim();
      setUndoStack((prev) => [...prev.slice(-14), { form, audit }]);
      skipNextAuditRef.current = true;
      setForm(working);
      notify?.('success', successLabel || `✓ Đã tự động sửa ${count} điểm kiểm định!`);
      if (titleModified) {
        void autoRerenderModalCoverForTitle(working);
      }
      void runModalAudit(working, 'FAST_CPU', { silent: true });
    },
    [form, audit, autoRerenderModalCoverForTitle, notify, runModalAudit]
  );

  const handleBulkClearFix = useCallback(() => {
    if (!form) return;
    const { appliedCount, nextDraft } = applyBulkClearFixes(form, audit?.issues || [], ignoredIssueIds);
    if (appliedCount === 0) return;
    const titleModified = String(nextDraft.title || '').trim() !== String(form.title || '').trim();
    setUndoStack((prev) => [...prev.slice(-14), { form, audit }]);
    skipNextAuditRef.current = true;
    setForm(nextDraft);
    notify?.('success', `✨ Đã tự sửa ${appliedCount} lỗi chính tả & Readability!`);
    if (titleModified) {
      void autoRerenderModalCoverForTitle(nextDraft);
    }
    void runModalAudit(nextDraft, 'FAST_CPU', { silent: true });
  }, [form, audit, autoRerenderModalCoverForTitle, ignoredIssueIds, notify, runModalAudit]);

  const handleIgnoreIssue = useCallback((issue) => {
    const id = issue?.issue_id || issue?.id;
    if (!id) return;
    setIgnoredIssueIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const latest = undoStack[undoStack.length - 1];
    skipNextAuditRef.current = true;
    setForm(latest.form);
    if (latest.audit !== undefined) setAudit(latest.audit);
    setUndoStack((prev) => prev.slice(0, -1));
  }, [undoStack]);

  const handleRewriteSection = useCallback(
    async (sectionIdx, editorialInstruction = '') => {
      if (!form || busy) return false;
      const targetSec = form.sections[sectionIdx];
      if (!targetSec) return false;

      setRewritingSectionIdx(sectionIdx);
      try {
        const cleanBullets = form.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean);
        const stage3Ctx = buildStage3AuditContextFields({
          lockedFacts: form.fact_brief || [],
          topicIntent: form.topic_intent,
          allowScoreClaims: form.allow_score_claims,
          mandatoryPoints: form.mandatory_points,
          matchFacts: form.match_facts,
        });

        const payload = {
          article_title: form.title,
          sport_type: form.sport_type,
          category: form.category,
          section_index: sectionIdx,
          current_heading: String(targetSec.heading || ''),
          current_body: String(targetSec.body || ''),
          editorial_instruction: String(editorialInstruction || '').trim() || undefined,
          length: audit?.length_preset || 'standard',
          focus_keyword: String(form.focus_keyword || '').trim() || undefined,
          summary_bullets: cleanBullets,
          sections: form.sections.map((s) => ({
            heading: String(s?.heading || '').trim(),
            body: String(s?.body || '').trim(),
          })),
          court_tip: form.court_tip,
          cta_label: form.cta_label,
          cta_url: form.cta_url,
          exclude_slug: article?.slug || undefined,
          ...stage3Ctx,
        };

        const res = await apiClient.post('/api/admin/news/rewrite-section', payload, {
          headers: getAdminAuthHeaders(),
          timeout: AI_GENERATION_TIMEOUT_MS,
        });

        const data = res.data || {};
        const rawHeading = data.heading ?? data.section?.heading;
        const rawBody = data.body ?? data.section?.body;
        const nextHeading =
          rawHeading !== undefined && rawHeading !== null && String(rawHeading).trim()
            ? String(rawHeading).trim()
            : String(targetSec.heading || '');
        const nextBody =
          rawBody !== undefined && rawBody !== null && String(rawBody).trim()
            ? String(rawBody).trim()
            : String(targetSec.body || '');

        setUndoStack((prev) => [...prev.slice(-14), { form, audit }]);
        const nextForm = {
          ...form,
          sections: form.sections.map((sec, i) =>
            i === sectionIdx ? { ...sec, heading: nextHeading, body: nextBody } : sec
          ),
        };

        skipNextAuditRef.current = true;
        setForm(nextForm);

        if (data.audit) {
          setAudit(normalizeAuditResult(data.audit, nextForm));
        } else {
          void runModalAudit(nextForm, 'FAST_CPU', { silent: true });
        }

        setFlashField(`section_${sectionIdx}_body`);
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => setFlashField(''), 1800);

        notify?.('success', `✨ Đã viết lại mục ${sectionIdx + 1} (bấm Hoàn tác để khôi phục nếu cần).`);
        return true;
      } catch (err) {
        notify?.(
          'error',
          extractApiError(
            err,
            'Không thể viết lại mục nội dung lúc này (POST /api/admin/news/rewrite-section).'
          )
        );
        return false;
      } finally {
        setRewritingSectionIdx(null);
      }
    },
    [article?.slug, audit, busy, form, notify, runModalAudit]
  );

  const handleExtendArticle = useCallback(async () => {
    if (!form || busy) return;
    const lenInfo = computeLengthStatus(audit, form, audit?.length_preset || 'standard');
    const targetIndices = pickSectionsToExtend(form.sections, {
      audit,
      minWords: lenInfo.minWords,
      maxSections: 3,
    });
    if (targetIndices.length === 0) {
      notify?.('info', 'Các mục nội dung đã đủ độ dài khuyến nghị.');
      return;
    }

    setUndoStack((prev) => [...prev.slice(-14), { form, audit }]);
    setExtendingArticle(true);
    let workingForm = {
      ...form,
      sections: form.sections.map((s) => ({ ...s })),
    };
    let rewrittenCount = 0;
    let lastAudit = null;

    try {
      const cleanBullets = workingForm.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean);
      const stage3Ctx = buildStage3AuditContextFields({
        lockedFacts: workingForm.fact_brief || [],
        topicIntent: workingForm.topic_intent,
        allowScoreClaims: workingForm.allow_score_claims,
        mandatoryPoints: workingForm.mandatory_points,
        matchFacts: workingForm.match_facts,
      });

      for (let step = 0; step < targetIndices.length; step += 1) {
        const secIdx = targetIndices[step];
        const targetSec = workingForm.sections[secIdx];
        if (!targetSec) continue;
        setRewritingSectionIdx(secIdx);
        setExtendProgressText(`Đang viết dài mục ${step + 1}/${targetIndices.length}…`);
        const curWords = countVietnameseWords(targetSec.body);
        const payload = {
          article_title: workingForm.title,
          sport_type: workingForm.sport_type,
          category: workingForm.category,
          section_index: secIdx,
          current_heading: String(targetSec.heading || ''),
          current_body: String(targetSec.body || ''),
          editorial_instruction: buildExtendSectionInstruction(curWords, 150),
          target_words: 150,
          focus_keyword: String(workingForm.focus_keyword || '').trim() || undefined,
          summary_bullets: cleanBullets,
          sections: workingForm.sections.map((s) => ({
            heading: String(s?.heading || '').trim(),
            body: String(s?.body || '').trim(),
          })),
          court_tip: workingForm.court_tip,
          cta_label: workingForm.cta_label,
          cta_url: workingForm.cta_url,
          exclude_slug: article?.slug || undefined,
          ...stage3Ctx,
        };
        const res = await apiClient.post('/api/admin/news/rewrite-section', payload, {
          headers: getAdminAuthHeaders(),
          timeout: AI_GENERATION_TIMEOUT_MS,
        });
        const data = res.data || {};
        const rawHeading = data.heading ?? data.section?.heading;
        const rawBody = data.body ?? data.section?.body;
        const nextHeading =
          rawHeading !== undefined && rawHeading !== null && String(rawHeading).trim()
            ? String(rawHeading).trim()
            : String(targetSec.heading || '');
        const nextBody =
          rawBody !== undefined && rawBody !== null && String(rawBody).trim()
            ? String(rawBody).trim()
            : String(targetSec.body || '');

        workingForm = {
          ...workingForm,
          sections: workingForm.sections.map((sec, i) =>
            i === secIdx ? { ...sec, heading: nextHeading, body: nextBody } : sec
          ),
        };
        rewrittenCount += 1;
        skipNextAuditRef.current = true;
        setForm(workingForm);
        if (data.audit) {
          lastAudit = normalizeAuditResult(data.audit, workingForm);
          setAudit(lastAudit);
        }
      }

      if (rewrittenCount > 0) {
        if (!lastAudit) {
          void runModalAudit(workingForm, 'FAST_CPU', { silent: true });
        }
        notify?.(
          'success',
          `✍️ Đã viết dài thêm ${rewrittenCount} mục ngắn nhất (giữ nguyên Sapo, các mục khác & ảnh bìa; bấm Hoàn tác để khôi phục).`
        );
      }
    } catch (err) {
      notify?.(
        'error',
        extractApiError(err, 'Không thể viết dài thêm bài viết lúc này (POST /api/admin/news/rewrite-section).')
      );
    } finally {
      setRewritingSectionIdx(null);
      setExtendingArticle(false);
      setExtendProgressText('');
    }
  }, [article?.slug, audit, busy, form, notify, runModalAudit]);

  const moveSection = (index, delta) => {
    setForm((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.sections.length) return prev;
      const next = [...prev.sections];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return { ...prev, sections: next };
    });
  };

  const buildPutPayload = () => {
    const cleanTitle = form.title.trim();
    if (!cleanTitle) {
      notify?.('error', 'Tiêu đề bài báo không được để trống.');
      return null;
    }
    const cleanCtaUrl = form.cta_url.trim();
    if (cleanCtaUrl && !cleanCtaUrl.startsWith('/')) {
      notify?.('error', 'Đường dẫn CTA chỉ được phép là link nội bộ SPORTY bắt đầu bằng dấu "/" (VD: /fields).');
      return null;
    }

    const cleanBullets = form.summary_bullets.map((b) => String(b || '').trim()).filter(Boolean);
    const cleanSections = form.sections
      .map((s) => ({ heading: String(s.heading || '').trim(), body: String(s.body || '').trim() }))
      .filter((s) => s.heading || s.body);
    const digestContent = cleanSections
      .map((s) => (s.heading ? `## ${s.heading}\n${s.body}` : s.body))
      .filter(Boolean)
      .join('\n\n');
    const cleanTip = form.court_tip.trim();

    return {
      title: cleanTitle,
      sport_type: form.sport_type,
      category: form.category,
      summary_bullets: cleanBullets,
      sections: cleanSections,
      court_tip: cleanTip,
      practical_tip: cleanTip,
      digest_content: digestContent || article.digest_content || '',
      cta_label: form.cta_label.trim(),
      cta_url: cleanCtaUrl,
      thumbnail_url: currentThumbUrl || undefined,
      cover_template: currentTemplate || undefined,
      quality_score: audit ? audit.google_readiness_score ?? audit.score : undefined,
      expires_at: fromDatetimeLocalValue(form.expires_at_local),
      scheduled_publish_at: fromDatetimeLocalValue(form.scheduled_publish_at_local),
      is_pinned: Boolean(form.is_pinned),
    };
  };

  const handleSaveAction = async (actionType) => {
    if (!article || !form) return;
    if (actionType === 'UNPUBLISH') {
      setSavingAction('UNPUBLISH');
      try {
        const res = await apiClient.post(
          `/api/admin/news/articles/${article.id}/unpublish`,
          { target_status: 'HIDDEN' },
          { headers: getAdminAuthHeaders(), timeout: 15000 }
        );
        const updated = normalizeArticle(res.data?.article || { ...article, status: 'HIDDEN' });
        notify?.('info', `🙈 Đã gỡ ẩn "${updated.title.slice(0, 50)}" khỏi Tạp chí.`);
        onSaved?.(updated);
        onClose?.();
      } catch (err) {
        notify?.('error', extractApiError(err, 'Không thể gỡ ẩn bài viết lúc này.'));
      } finally {
        setSavingAction('');
      }
      return;
    }

    if (actionType === 'SCHEDULE' && !form.scheduled_publish_at_local) {
      notify?.('error', 'Vui lòng chọn ngày giờ hẹn đăng (Giờ Việt Nam) trước khi bấm Hẹn giờ.');
      return;
    }

    const putPayload = buildPutPayload();
    if (!putPayload) return;

    setSavingAction(actionType);
    const headers = getAdminAuthHeaders();
    try {
      const putRes = await apiClient.put(`/api/admin/news/articles/${article.id}`, putPayload, {
        headers,
        timeout: 20000,
      });
      let finalRaw = putRes.data?.article ?? putRes.data?.data ?? putRes.data;

      if (actionType === 'PUBLISH') {
        const pubRes = await apiClient.post(
          `/api/admin/news/articles/${article.id}/publish`,
          {},
          { headers, timeout: 15000 }
        );
        finalRaw = pubRes.data?.article ?? finalRaw;
      } else if (actionType === 'SCHEDULE') {
        const schRes = await apiClient.post(
          `/api/admin/news/articles/${article.id}/schedule`,
          { scheduled_publish_at: fromDatetimeLocalValue(form.scheduled_publish_at_local) },
          { headers, timeout: 15000 }
        );
        finalRaw = schRes.data?.article ?? finalRaw;
      }

      const updated = normalizeArticle(finalRaw?.id ? finalRaw : { ...article, ...putPayload });
      notify?.(
        'success',
        actionType === 'PUBLISH'
          ? `🚀 Đã lưu & xuất bản "${updated.title.slice(0, 50)}" lên Tạp chí!`
          : actionType === 'SCHEDULE'
            ? `⏰ Đã đặt lịch tự đăng cho "${updated.title.slice(0, 50)}".`
            : `💾 Đã lưu nội dung biên tập "${updated.title.slice(0, 50)}".`
      );
      onSaved?.(updated);
      onClose?.();
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể lưu nội dung biên tập bài viết.'));
    } finally {
      setSavingAction('');
    }
  };

  const handleRerenderCover = async (templateId) => {
    if (!article) return;
    setRerenderingTpl(templateId);
    try {
      const res = await apiClient.post(
        `/api/admin/news/articles/${article.id}/rerender-cover`,
        { cover_template: templateId },
        { headers: getAdminAuthHeaders(), timeout: 25000 }
      );
      const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url || currentThumbUrl;
      const nextTpl = res.data?.cover_template || templateId;
      const ver = Date.now();
      setCurrentThumbUrl(nextUrl);
      setCurrentTemplate(nextTpl);
      setLocalCacheBust(ver);
      setCoverError(false);
      onCoverUpdated?.(article.id, nextUrl, nextTpl, ver);
      notify?.('success', `🎨 Đã chuyển bìa WebP sang mẫu "${nextTpl}"!`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể tạo lại ảnh bìa WebP lúc này.'));
    } finally {
      setRerenderingTpl('');
    }
  };

  const handleUploadCover = async (file) => {
    if (!article || !file) return;
    if (file.size > MAX_COVER_UPLOAD_BYTES) {
      notify?.('error', 'Ảnh bìa tải lên vượt quá giới hạn 5MB. Vui lòng chọn ảnh nhẹ hơn.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setUploadingCover(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiClient.post(
        `/api/admin/news/articles/${article.id}/upload-cover`,
        fd,
        { headers: { ...getAdminAuthHeaders(), 'Content-Type': 'multipart/form-data' }, timeout: 30000 }
      );
      const nextUrl = res.data?.thumbnail_url || res.data?.article?.thumbnail_url || currentThumbUrl;
      const nextTpl = res.data?.cover_template || 'custom_upload';
      const ver = Date.now();
      setCurrentThumbUrl(nextUrl);
      setCurrentTemplate(nextTpl);
      setLocalCacheBust(ver);
      setCoverError(false);
      onCoverUpdated?.(article.id, nextUrl, nextTpl, ver);
      notify?.('success', '📤 Đã tải lên & chuẩn hóa ảnh bìa 1200×630 WebP!');
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể tải ảnh bìa (hỗ trợ PNG/JPG/WEBP ≤ 5MB).'));
    } finally {
      setUploadingCover(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const titleIssues = useMemo(
    () =>
      (audit?.issues || []).filter(
        (iss) => !ignoredIssueIds.has(iss.issue_id || iss.id) && (iss.target_field || iss.field) === 'title'
      ),
    [audit, ignoredIssueIds]
  );

  const courtTipIssues = useMemo(
    () =>
      (audit?.issues || []).filter(
        (iss) => !ignoredIssueIds.has(iss.issue_id || iss.id) && (iss.target_field || iss.field) === 'court_tip'
      ),
    [audit, ignoredIssueIds]
  );

  const ctaIssues = useMemo(() => {
    const matched = (audit?.issues || []).filter((iss) => {
      if (ignoredIssueIds.has(iss.issue_id || iss.id)) return false;
      const f = String(iss.target_field || iss.field || '');
      return f === 'cta_label' || f === 'cta_url' || f === 'cta';
    });
    const hasPrimaryCta = matched.some((iss) => (iss.target_field || iss.field) === 'cta');
    return hasPrimaryCta
      ? matched.filter((iss) => {
          const f = String(iss.target_field || iss.field || '');
          return f === 'cta' || !iss.recommended_cta;
        })
      : matched;
  }, [audit, ignoredIssueIds]);

  const clearFixableCount = useMemo(
    () =>
      (audit?.issues || []).filter((iss) => {
        const id = iss.issue_id || iss.id;
        if (ignoredIssueIds.has(id) || !isIssueAutoFixable(iss)) return false;
        const cat = String(iss.category || iss.type || '').toUpperCase();
        return iss.severity === 'error' || cat === 'SPELLING' || cat === 'READABILITY';
      }).length,
    [audit, ignoredIssueIds]
  );

  if (!article || !form || typeof document === 'undefined') return null;

  const originMeta = ORIGIN_META[article.origin_type] || ORIGIN_META.AI_TOPIC;
  const stMeta = STATUS_META[article.status] || STATUS_META.DRAFT;
  const previewSrc = coverError
    ? resolveNewsCoverFallback(form.sport_type)
    : resolveNewsThumbnailUrl(currentThumbUrl, form.sport_type, localCacheBust);
  const titleLen = form.title.trim().length;

  return createPortal(
    <div
      className="admin-sports-news-panel fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Biên tập bài viết, kiểm định Google News và đổi bìa SPORTY"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCloseSafe();
      }}
    >
      <div className="w-full max-w-6xl h-[92vh] rounded-2xl bg-[#0b121e] border border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-3 bg-[#0c1320] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Edit3 size={16} className="text-emerald-400 shrink-0" />
            <h2 className="text-sm sm:text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0">
              Trình Biên Tập Chi Tiết • Kiểm Định Google News &amp; Đổi Bìa WebP
            </h2>
            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${originMeta.badgeClass}`}>
              {originMeta.label}
            </span>
            <span className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${stMeta.badgeClass}`}>
              {stMeta.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {clearFixableCount > 0 && (
              <button
                type="button"
                onClick={handleBulkClearFix}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 asn-emerald text-[11px] font-extrabold cursor-pointer"
              >
                <Sparkles size={11} />
                <span>✨ Tự sửa ({clearFixableCount})</span>
              </button>
            )}
            {undoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndo}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/50 text-amber-200 asn-amber text-[11px] font-bold cursor-pointer"
              >
                <Undo2 size={11} />
                <span>Hoàn tác ({undoStack.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCloseSafe}
              aria-label="Đóng"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 2-Column Independent Scroll Workspace */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* LEFT COLUMN (7 cols): Interactive Section Editor */}
          <div
            ref={leftPaneRef}
            className="lg:col-span-7 overflow-y-auto p-5 space-y-4 border-b lg:border-b-0 lg:border-r border-slate-800 [scrollbar-width:thin]"
          >
            {/* Title + Real-Time SERP Length Pill */}
            <div
              data-audit-field="title"
              className={`space-y-1.5 rounded-xl transition-all ${
                flashField === 'title' ? 'p-2 -m-2 bg-emerald-950/35 ring-2 ring-emerald-400/80' : ''
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="ed-title" className="text-[11px] font-bold text-[#94a3b8] asn-muted">
                  Tiêu đề bài báo (*)
                </label>
                <span
                  className={`px-2 py-0.5 rounded-full border font-mono text-[10px] font-extrabold ${
                    titleLen >= 45 && titleLen <= 68
                      ? 'bg-emerald-500/18 border-emerald-400/55 text-emerald-200 asn-emerald'
                      : 'bg-amber-500/18 border-amber-400/55 text-amber-200 asn-amber'
                  }`}
                >
                  {titleLen} ký tự • 45–68 chuẩn Google
                </span>
              </div>
              <input
                id="ed-title"
                type="text"
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-emerald-400 px-3 py-2 text-sm font-extrabold text-[#f8fafc] sporty-vi-heading focus:outline-none"
              />
              {titleIssues.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {titleIssues.map((iss) => {
                    const isErr = iss.severity === 'error';
                    return (
                      <div
                        key={iss.issue_id || iss.id}
                        className={`inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                          isErr
                            ? 'bg-red-950/45 border-red-500/40 text-red-200 asn-rose'
                            : 'bg-amber-950/40 border-amber-400/50 text-amber-200 asn-amber'
                        }`}
                      >
                        <span>{iss.reason || iss.badge_label}</span>
                        {isIssueAutoFixable(iss) && (
                          <button
                            type="button"
                            onClick={() => handleApplyFix(iss)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/60 text-emerald-200 asn-emerald text-[10px] font-extrabold cursor-pointer"
                          >
                            <Check size={10} />
                            <span>{iss.action_label || '✓ Sửa'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleIgnoreIssue(iss)}
                          className="px-1 text-[10px] text-slate-400 asn-muted hover:text-slate-200 cursor-pointer bg-transparent border-0"
                        >
                          Bỏ qua
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Metadata Row + Focus Keyword */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-4">
                <label htmlFor="ed-sport" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">
                  Bộ môn
                </label>
                <select
                  id="ed-sport"
                  value={form.sport_type}
                  onChange={(e) => {
                    const nextSport = e.target.value;
                    const hasLinked = Boolean(String(article?.linked_entity_ref || '').trim());
                    setForm((p) => {
                      if (hasLinked) return { ...p, sport_type: nextSport };
                      const syncedCta = getDefaultCtaForSport(nextSport);
                      return {
                        ...p,
                        sport_type: nextSport,
                        cta_label: syncedCta.cta_label,
                        cta_url: syncedCta.cta_url,
                      };
                    });
                  }}
                  className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 text-xs font-bold text-[#f8fafc]"
                >
                  {SPORTS.map((sp) => (
                    <option key={sp} value={sp}>
                      {SPORT_META[sp]?.icon || '🏅'} {sp}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <label htmlFor="ed-cat" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">
                  Chuyên mục
                </label>
                <select
                  id="ed-cat"
                  value={form.category}
                  onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                  className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 text-xs font-bold text-[#f8fafc]"
                >
                  {EDITORIAL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <label htmlFor="ed-focus-kw" className="block text-[11px] font-bold text-emerald-300 asn-emerald mb-1">
                  🎯 Từ khóa SEO chính
                </label>
                <input
                  id="ed-focus-kw"
                  type="text"
                  value={form.focus_keyword}
                  onChange={(e) => {
                    const val = e.target.value;
                    focusKeywordTouchedRef.current = Boolean(val.trim());
                    setForm((p) => ({ ...p, focus_keyword: val }));
                  }}
                  placeholder={audit?.measured_focus_keyword || 'VD: Pickleball SPORTY'}
                  className="w-full rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-2 text-xs font-bold text-[#f8fafc]"
                />
              </div>
            </div>

            {/* 3 Summary Bullets */}
            <div className="space-y-2">
              <div className="text-[11px] font-extrabold text-emerald-300 asn-emerald">
                ⚡ 3 ý tóm tắt nhanh 30 giây (Sapo)
              </div>
              {form.summary_bullets.map((b, idx) => (
                <div
                  key={idx}
                  data-audit-field={`summary_${idx}`}
                  className={flashField === `summary_${idx}` ? 'rounded-lg ring-2 ring-emerald-400/80' : ''}
                >
                  <input
                    type="text"
                    value={b}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((p) => {
                        const next = [...p.summary_bullets];
                        next[idx] = val;
                        return { ...p, summary_bullets: next };
                      });
                    }}
                    placeholder={`Ý chính ${idx + 1}...`}
                    className="w-full rounded-lg bg-[#090d16] border border-slate-700 focus:border-emerald-400 px-3 py-1.5 text-xs text-[#f8fafc] focus:outline-none"
                  />
                </div>
              ))}
            </div>

            {/* Shared HybridSectionEditor with 3-tone highlights + Floating Popover */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold text-cyan-300 asn-cyan">
                  📰 Nội dung theo mục (H2 Sections • Highlight &amp; Sửa 1 chạm)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setForm((p) => ({ ...p, sections: [...p.sections, { heading: '', body: '' }] }))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] font-bold text-slate-200 cursor-pointer"
                >
                  <Plus size={12} /> Thêm mục H2
                </button>
              </div>

              {form.sections.map((sec, idx) => (
                <HybridSectionEditor
                  key={idx}
                  index={idx}
                  totalSections={form.sections.length}
                  section={sec}
                  issues={audit?.issues || []}
                  ignoredIssueIds={ignoredIssueIds}
                  auditEnabled
                  isActive={activeSectionIdx === idx}
                  flashField={flashField}
                  isRewriting={rewritingSectionIdx === idx}
                  rewriteBusy={busy}
                  onFocusSection={setActiveSectionIdx}
                  onChangeHeading={(val) =>
                    setForm((p) => ({
                      ...p,
                      sections: p.sections.map((it, i) => (i === idx ? { ...it, heading: val } : it)),
                    }))
                  }
                  onChangeBody={(val) =>
                    setForm((p) => ({
                      ...p,
                      sections: p.sections.map((it, i) => (i === idx ? { ...it, body: val } : it)),
                    }))
                  }
                  onMoveUp={() => moveSection(idx, -1)}
                  onMoveDown={() => moveSection(idx, 1)}
                  onRemove={() =>
                    setForm((p) => ({ ...p, sections: p.sections.filter((_, i) => i !== idx) }))
                  }
                  onRewriteSection={handleRewriteSection}
                  onApplyFix={handleApplyFix}
                  onIgnoreIssue={handleIgnoreIssue}
                />
              ))}
            </div>

            {/* Court Tip */}
            <div
              data-audit-field="court_tip"
              className={flashField === 'court_tip' ? 'rounded-xl ring-2 ring-emerald-400/80 p-1 -m-1' : ''}
            >
              <label htmlFor="ed-tip" className="block text-[11px] font-extrabold text-amber-300 asn-amber mb-1">
                💡 Mẹo Ra Sân (court_tip)
              </label>
              <textarea
                id="ed-tip"
                rows={2}
                value={form.court_tip}
                onChange={(e) => setForm((p) => ({ ...p, court_tip: e.target.value }))}
                placeholder="Mẹo thực tế người chơi áp dụng ngay trên sân..."
                className="w-full rounded-xl bg-[#090d16] border border-slate-700 focus:border-amber-400 px-3 py-2 text-xs text-[#f8fafc] focus:outline-none"
              />
              {courtTipIssues.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {courtTipIssues.map((iss) => (
                    <ZenInlineIssueStrip
                      key={iss.issue_id || iss.id}
                      issue={iss}
                      onApplyFix={handleApplyFix}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Internal CTA + Pin + Expires */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div
                data-audit-field="cta"
                className={`sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl transition-all ${
                  flashField === 'cta' || flashField === 'cta_url' || flashField === 'cta_label'
                    ? 'ring-2 ring-emerald-400/80 p-1.5 -m-1.5 bg-emerald-950/25'
                    : ''
                }`}
              >
                <div>
                  <label htmlFor="ed-cta-label" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">
                    Nhãn nút CTA (cta_label)
                  </label>
                  <input
                    id="ed-cta-label"
                    type="text"
                    value={form.cta_label}
                    onChange={(e) => setForm((p) => ({ ...p, cta_label: e.target.value }))}
                    placeholder="VD: Đặt sân Bóng đá SPORTY ngay"
                    className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-3 py-1.5 text-xs text-[#f8fafc]"
                  />
                </div>
                <div data-audit-field="cta_url">
                  <label htmlFor="ed-cta-url" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">
                    Đường dẫn CTA nội bộ (bắt đầu bằng /)
                  </label>
                  <input
                    id="ed-cta-url"
                    type="text"
                    value={form.cta_url}
                    onChange={(e) => setForm((p) => ({ ...p, cta_url: e.target.value }))}
                    placeholder="/fields?sport=football"
                    className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-3 py-1.5 text-xs font-mono text-[#f8fafc]"
                  />
                </div>
              </div>
              {ctaIssues.length > 0 && (
                <div className="sm:col-span-2 flex flex-wrap gap-1.5">
                  {ctaIssues.map((iss) => (
                    <ZenInlineIssueStrip
                      key={iss.issue_id || iss.id}
                      issue={iss}
                      onApplyFix={handleApplyFix}
                    />
                  ))}
                </div>
              )}
              <div>
                <label htmlFor="ed-exp" className="block text-[11px] font-bold text-amber-300 asn-amber mb-1">
                  📦 Tự động lưu trữ khi hết hạn (expires_at)
                </label>
                <input
                  id="ed-exp"
                  type="datetime-local"
                  value={form.expires_at_local}
                  onChange={(e) => setForm((p) => ({ ...p, expires_at_local: e.target.value }))}
                  className="w-full rounded-lg bg-[#090d16] border border-slate-700 px-3 py-1.5 text-xs font-mono text-[#f8fafc]"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-1.5 text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_pinned}
                    onChange={(e) => setForm((p) => ({ ...p, is_pinned: e.target.checked }))}
                    className="accent-amber-400"
                  />
                  <span className="text-amber-300 asn-amber">📌 Ghim nổi bật Trang chủ</span>
                </label>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN (5 cols): Live Google News & Spell Audit + Cover Switcher + Actions */}
          <div className="lg:col-span-5 overflow-y-auto p-4 space-y-4 bg-[#070c14] [scrollbar-width:thin]">
            {/* Shared 2-Tier Google News & Spell Audit Inspector */}
            <GoogleAuditInspectorPanel
              compact
              audit={audit}
              draft={form}
              lengthPreset={audit?.length_preset || 'standard'}
              auditing={auditing}
              deepAuditing={deepAuditing}
              optimizingAi={optimizingAi}
              extendingArticle={extendingArticle}
              extendProgressText={extendProgressText}
              busy={busy}
              ignoredIssueIds={ignoredIssueIds}
              onSelectIssueField={handleSelectIssueField}
              onApplyFix={handleApplyFix}
              onApplyFixList={handleApplyFixList}
              onRewriteSection={handleRewriteSection}
              onExtendArticle={handleExtendArticle}
              onIgnoreIssue={handleIgnoreIssue}
              onRestoreIgnored={() => setIgnoredIssueIds(new Set())}
              onRunFastCpu={() => void runModalAudit(form, 'FAST_CPU', { silent: false })}
              onRunDeepAi={() => void runModalAudit(form, 'DEEP_AI', { silent: false })}
              onRunAiOptimize={() => void runModalAudit(form, 'AI_OPTIMIZE', { silent: false })}
            />

            {/* Cover Preview & 6-Template Switcher */}
            <div className="rounded-2xl bg-[#0d1526]/92 border border-slate-800 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-extrabold text-[#f8fafc]">
                <span className="inline-flex items-center gap-1.5">
                  <ImageIcon size={14} className="text-emerald-400" /> Ảnh Bìa Tạp Chí 16:9 WebP
                </span>
                <span className="font-mono text-[10.5px] text-cyan-300 asn-cyan">
                  {currentTemplate || 'mặc định'}
                </span>
              </div>
              <div className="relative aspect-video rounded-xl overflow-hidden border border-slate-700 bg-slate-900 shadow-lg">
                <img
                  key={`${currentThumbUrl}_${localCacheBust}`}
                  src={previewSrc}
                  alt={form.title}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (currentThumbUrl && !coverError) setCoverError(true);
                  }}
                  className="w-full h-full object-cover"
                />
                {(uploadingCover || rerenderingTpl) && (
                  <div className="absolute inset-0 bg-slate-950/75 flex items-center justify-center gap-2 text-xs font-extrabold text-emerald-300 asn-emerald">
                    <Loader2 size={16} className="animate-spin" />
                    <span>Đang kết xuất ảnh bìa WebP...</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {COVER_TEMPLATES.map((tpl) => {
                  const isCurrent = currentTemplate === tpl.id;
                  const isBusyTpl = rerenderingTpl === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRerenderCover(tpl.id)}
                      className={`text-left rounded-xl p-2 border transition-all cursor-pointer disabled:opacity-55 ${
                        isCurrent
                          ? 'bg-emerald-500/20 border-emerald-400/70'
                          : 'bg-slate-900 border-slate-800 hover:border-cyan-400/50'
                      }`}
                    >
                      <div className={`h-2.5 rounded bg-gradient-to-r ${tpl.swatch} mb-1`} />
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10.5px] font-bold text-slate-100 truncate py-1">
                          {tpl.label}
                        </span>
                        {isBusyTpl ? (
                          <Loader2 size={11} className="animate-spin text-emerald-400" />
                        ) : (
                          <Sparkles size={11} className={isCurrent ? 'text-emerald-400' : 'text-slate-500'} />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadCover(f);
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/55 text-cyan-200 asn-cyan text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {uploadingCover ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                <span>📤 Tải ảnh bìa riêng (PNG/JPG/WEBP ≤ 5MB)</span>
              </button>
            </div>

            {/* Schedule Datetime + Bottom Action Bar */}
            <div className="rounded-2xl bg-[#0d1526]/92 border border-slate-800 p-3.5 space-y-3">
              <div>
                <label htmlFor="ed-sched" className="block text-[11px] font-bold text-cyan-300 asn-cyan mb-1">
                  ⏰ Hẹn giờ xuất bản tự động (scheduled_publish_at)
                </label>
                <input
                  id="ed-sched"
                  type="datetime-local"
                  value={form.scheduled_publish_at_local}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, scheduled_publish_at_local: e.target.value }))
                  }
                  className="w-full rounded-lg bg-slate-900 border border-slate-700 focus:border-cyan-400 px-3 py-1.5 text-xs font-mono text-[#f8fafc]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveAction('SAVE')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/60 text-indigo-200 asn-indigo text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {savingAction === 'SAVE' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>💾 Lưu nội dung</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveAction('PUBLISH')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 hover:from-emerald-300 hover:to-cyan-300 text-slate-950 asn-dark-ink text-xs font-black cursor-pointer disabled:opacity-50 border-0"
                >
                  {savingAction === 'PUBLISH' ? (
                    <Loader2 size={13} className="animate-spin text-slate-950 asn-dark-ink" />
                  ) : (
                    <CheckCircle2 size={13} className="text-slate-950 asn-dark-ink" />
                  )}
                  <span className="text-slate-950 asn-dark-ink">🚀 Lưu &amp; Đăng ngay</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveAction('SCHEDULE')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/60 text-cyan-200 asn-cyan text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {savingAction === 'SCHEDULE' ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Calendar size={13} />
                  )}
                  <span>⏰ Hẹn giờ đăng</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveAction('UNPUBLISH')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/50 text-rose-200 asn-rose text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {savingAction === 'UNPUBLISH' ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <EyeOff size={13} />
                  )}
                  <span>🙈 Gỡ ẩn</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
