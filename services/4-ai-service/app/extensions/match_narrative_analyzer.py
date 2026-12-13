"""
SPORTY - Pure CPU Match Narrative & Tactical Archetype Analyzer (Stage 2/3)
File: services/4-ai-service/app/extensions/match_narrative_analyzer.py

Phân tích cốt truyện chiến thuật trận đấu 100% trên CPU (< 10ms, 0% GPU VRAM):
- `classify_tactical_archetype(match_data)`:
  Phân loại chính xác 5 hình thái chiến thuật báo chí tiếng Việt:
  1. "PHÒNG NGỰ PHẢN CÔNG LẠNH LÙNG & CHUYỂN ĐỔI TRẠNG THÁI SẮC LẸM"
     (Đội thắng cầm bóng < 45% + hiệu suất dứt điểm / trúng đích sắc bén)
  2. "ÁP ĐẶT THẾ TRẬN TOÀN DIỆN & BÓP NGHẸT KHU TRUNG TUYẾN"
     (Đội thắng cầm bóng >= 58% và tổng số cú sút >= 1.5x đối thủ)
  3. "MÀN RƯỢT ĐUỔI TỶ SỐ NGHẸT THỞ & BẢN LĨNH ĐÁP TRẢ TỨC THÌ"
     (Cả hai đội đều ghi bàn và bàn vươn lên diễn ra <= 8 phút sau bàn gỡ hòa)
  4. "KỊCH TÍNH PHÚT CUỐI & ĐÒN KẾT LIỄU THỜI KHẮC QUYẾT ĐỊNH"
     (Bàn thắng ấn định chiến thắng diễn ra từ phút 85' trở đi)
  5. "ĐẤU TRÍ CHIẾN THUẬT CHẶT CHẼ ĐỊNH ĐOẠT BỞI KHOẢNH KHẮC CÁ NHÂN"
     (Hòa 0-0/1-1 hoặc thắng sát nút 1 bàn với thế trận cân bằng)
- `identify_turning_point(match_data)`:
  Phát hiện bước ngoặt quyết định (thẻ đỏ, bàn mở tỷ số/bứt phá cuối hiệp 1 `40'–45+'`,
  màn đáp trả nhanh sau bàn gỡ hòa VD `48' -> 51'` chỉ trong 3 phút, cú đúp ngôi sao,
  cùng bình luận hiệu suất dứt điểm trúng đích).
- Hỗ trợ nhận diện tổ hợp (compound narrative) để làm nổi bật đồng thời cả lối chơi
  phản công/cầm bóng thấp lẫn bước ngoặt đáp trả nhanh trong `narrative_insight`.
"""

from __future__ import annotations

import time
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

ARCHETYPE_COUNTER_ATTACK = "PHÒNG NGỰ PHẢN CÔNG LẠNH LÙNG & CHUYỂN ĐỔI TRẠNG THÁI SẮC LẸM"
ARCHETYPE_TOTAL_DOMINANCE = "ÁP ĐẶT THẾ TRẬN TOÀN DIỆN & BÓP NGHẸT KHU TRUNG TUYẾN"
ARCHETYPE_THRILLER_RESPONSE = "MÀN RƯỢT ĐUỔI TỶ SỐ NGHẸT THỞ & BẢN LĨNH ĐÁP TRẢ TỨC THÌ"
ARCHETYPE_LATE_DRAMA = "KỊCH TÍNH PHÚT CUỐI & ĐÒN KẾT LIỄU THỜI KHẮC QUYẾT ĐỊNH"
ARCHETYPE_TACTICAL_CHESS = "ĐẤU TRÍ CHIẾN THUẬT CHẶT CHẼ ĐỊNH ĐOẠT BỞI KHOẢNH KHẮC CÁ NHÂN"


def _to_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        return float(str(val).strip().rstrip("%").replace(",", "."))
    except Exception:
        return None


def _to_int(val: Any) -> Optional[int]:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


def _extract_sides(match_data: Dict[str, Any]) -> Dict[str, Any]:
    home_team = str(match_data.get("home_team") or "Đội chủ nhà").strip()
    away_team = str(match_data.get("away_team") or "Đội khách").strip()
    hs = _to_int(match_data.get("home_score"))
    as_ = _to_int(match_data.get("away_score"))
    stats = match_data.get("team_stats") if isinstance(match_data.get("team_stats"), dict) else {}

    hp = _to_float(stats.get("home_possession_pct"))
    ap = _to_float(stats.get("away_possession_pct"))
    if (hp is None or ap is None) and isinstance(stats.get("possession_pct"), dict):
        pm = stats["possession_pct"]
        if hp is None:
            hp = _to_float(pm.get(home_team) if home_team in pm else pm.get("home"))
        if ap is None:
            ap = _to_float(pm.get(away_team) if away_team in pm else pm.get("away"))
    if hp is not None and ap is None:
        ap = round(100.0 - hp, 1)
    elif ap is not None and hp is None:
        hp = round(100.0 - ap, 1)

    h_shots = _to_int(stats.get("home_total_shots"))
    a_shots = _to_int(stats.get("away_total_shots"))
    if (h_shots is None or a_shots is None) and isinstance(stats.get("total_shots"), dict):
        sm = stats["total_shots"]
        h_shots = h_shots if h_shots is not None else _to_int(sm.get(home_team) if home_team in sm else sm.get("home"))
        a_shots = a_shots if a_shots is not None else _to_int(sm.get(away_team) if away_team in sm else sm.get("away"))

    h_sot = _to_int(stats.get("home_shots_on_target"))
    a_sot = _to_int(stats.get("away_shots_on_target"))
    if (h_sot is None or a_sot is None) and isinstance(stats.get("shots_on_target"), dict):
        sotm = stats["shots_on_target"]
        h_sot = h_sot if h_sot is not None else _to_int(sotm.get(home_team) if home_team in sotm else sotm.get("home"))
        a_sot = a_sot if a_sot is not None else _to_int(sotm.get(away_team) if away_team in sotm else sotm.get("away"))

    raw_events = match_data.get("timeline_events") or match_data.get("key_events") or []
    events = [dict(e) for e in raw_events if isinstance(e, dict)]
    events.sort(key=lambda e: (int(_to_int(e.get("minute")) or 0), int(_to_int(e.get("extra_minute")) or 0)))

    winner_side: Optional[str] = None
    if hs is not None and as_ is not None:
        if hs > as_:
            winner_side = "home"
        elif as_ > hs:
            winner_side = "away"

    return {
        "home_team": home_team,
        "away_team": away_team,
        "home_score": hs,
        "away_score": as_,
        "winner_side": winner_side,
        "winner_team": home_team if winner_side == "home" else (away_team if winner_side == "away" else ""),
        "loser_team": away_team if winner_side == "home" else (home_team if winner_side == "away" else ""),
        "home_poss": hp,
        "away_poss": ap,
        "home_shots": h_shots,
        "away_shots": a_shots,
        "home_sot": h_sot,
        "away_sot": a_sot,
        "events": events,
    }


def _find_fast_equalizer_response(sides: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Phát hiện tình huống cả hai đội đều ghi bàn và bàn vươn lên dẫn trước diễn ra trong <= 8 phút
    sau bàn gỡ hòa (ví dụ 1-0 -> 1-1 ở phút 48' -> 2-1 ở phút 51', chỉ cách nhau 3 phút!).
    """
    hs = sides["home_score"]
    as_ = sides["away_score"]
    if hs is None or as_ is None or hs <= 0 or as_ <= 0:
        return None

    goals = [
        e for e in sides["events"]
        if str(e.get("event_kind") or "GOAL").upper() in ("GOAL", "PENALTY_GOAL", "OWN_GOAL")
    ]
    if len(goals) < 3:
        return None

    home_team = sides["home_team"]
    away_team = sides["away_team"]
    has_team_tags = all(bool(str(g.get("team_name") or "").strip()) for g in goals)

    if has_team_tags:
        run_h = 0
        run_a = 0
        last_eq: Optional[Dict[str, Any]] = None
        for g in goals:
            tname = str(g.get("team_name") or "").strip()
            kind = str(g.get("event_kind") or "GOAL").upper()
            # Own goal credits the opposing side if team_name is scorer's own team, else direct
            if tname.lower() == home_team.lower():
                if kind == "OWN_GOAL":
                    run_a += 1
                else:
                    run_h += 1
            elif tname.lower() == away_team.lower():
                if kind == "OWN_GOAL":
                    run_h += 1
                else:
                    run_a += 1
            else:
                continue

            if run_h == run_a and run_h > 0:
                last_eq = g
            elif last_eq is not None and abs(run_h - run_a) == 1:
                m_eq = int(_to_int(last_eq.get("minute")) or 0)
                m_go = int(_to_int(g.get("minute")) or 0)
                delta = m_go - m_eq
                if 0 <= delta <= 8:
                    return {
                        "equalizer": last_eq,
                        "go_ahead": g,
                        "delta_min": delta,
                        "score_after": f"{run_h}-{run_a}",
                    }
                last_eq = None
        return None

    # Fallback when inline prompt omitted club labels on scorers (e.g. 2-1 with 3 goals: 29', 48', 51'):
    # In a 2-1 match with 3 goals, check consecutive late pair (g[1] -> g[2]) within <= 8 minutes
    if (hs + as_) == len(goals) and abs(hs - as_) == 1:
        g_prev = goals[-2]
        g_last = goals[-1]
        m_prev = int(_to_int(g_prev.get("minute")) or 0)
        m_last = int(_to_int(g_last.get("minute")) or 0)
        delta = m_last - m_prev
        if 0 <= delta <= 8 and m_prev > 0 and m_last > 0:
            return {
                "equalizer": g_prev,
                "go_ahead": g_last,
                "delta_min": delta,
                "score_after": f"{hs}-{as_}",
            }
    return None


def _detect_archetype_signals(sides: Dict[str, Any]) -> Tuple[str, List[str], Dict[str, Any]]:
    hs = sides["home_score"]
    as_ = sides["away_score"]
    winner_side = sides["winner_side"]
    goals = [
        e for e in sides["events"]
        if str(e.get("event_kind") or "GOAL").upper() in ("GOAL", "PENALTY_GOAL", "OWN_GOAL")
    ]

    matches: List[str] = []
    signals: Dict[str, Any] = {}

    if winner_side is not None:
        win_poss = sides["home_poss"] if winner_side == "home" else sides["away_poss"]
        lose_poss = sides["away_poss"] if winner_side == "home" else sides["home_poss"]
        win_shots = sides["home_shots"] if winner_side == "home" else sides["away_shots"]
        lose_shots = sides["away_shots"] if winner_side == "home" else sides["home_shots"]
        win_sot = sides["home_sot"] if winner_side == "home" else sides["away_sot"]
        lose_sot = sides["away_sot"] if winner_side == "home" else sides["home_sot"]
        win_goals = hs if winner_side == "home" else as_

        # 1. Counter-attack / low-possession clinical efficiency
        if win_poss is not None and win_poss < 45.0:
            sot_efficient = True
            if win_sot is not None and lose_sot is not None:
                sot_efficient = (win_sot >= max(1, (win_goals or 1))) and (
                    win_sot >= lose_sot or ((win_goals or 0) / max(1, win_sot) >= 0.25)
                )
            if sot_efficient:
                matches.append(ARCHETYPE_COUNTER_ATTACK)
                signals["low_possession_win"] = {
                    "winner": sides["winner_team"],
                    "winner_poss": win_poss,
                    "loser": sides["loser_team"],
                    "loser_poss": lose_poss,
                    "winner_sot": win_sot,
                    "loser_sot": lose_sot,
                }

        # 2. Total dominance (possession >= 58% & total shots >= 1.5x opponent)
        if win_poss is not None and win_poss >= 58.0:
            shots_dominant = False
            if win_shots is not None and lose_shots is not None:
                shots_dominant = win_shots >= max(1.0, lose_shots * 1.5)
            elif win_shots is None and lose_shots is None and hs is not None and as_ is not None and abs(hs - as_) >= 2:
                shots_dominant = True
            if shots_dominant:
                matches.append(ARCHETYPE_TOTAL_DOMINANCE)
                signals["total_dominance"] = {
                    "winner": sides["winner_team"],
                    "winner_poss": win_poss,
                    "winner_shots": win_shots,
                    "loser_shots": lose_shots,
                }

        # 4. Late winner (>= 85')
        if goals:
            last_goal = goals[-1]
            last_min = int(_to_int(last_goal.get("minute")) or 0)
            if last_min >= 85 and hs is not None and as_ is not None and abs(hs - as_) <= 2:
                matches.append(ARCHETYPE_LATE_DRAMA)
                signals["late_winner"] = last_goal

    # 3. Fast response thriller (both teams scored & go-ahead <= 8 min after equalizer)
    fast_resp = _find_fast_equalizer_response(sides)
    if fast_resp is not None:
        matches.append(ARCHETYPE_THRILLER_RESPONSE)
        signals["fast_response"] = fast_resp

    # 5. Balanced tactical chess match (0-0 / 1-1 draw or tight 1-goal balanced stats)
    if not matches:
        matches.append(ARCHETYPE_TACTICAL_CHESS)

    primary = matches[0]
    secondary = [m for m in matches[1:] if m != primary]
    return primary, secondary, signals


def classify_tactical_archetype(match_data: Optional[Dict[str, Any]]) -> str:
    """
    Phân loại hình thái chiến thuật chính của trận đấu dựa trên tỷ số, kiểm soát bóng,
    số cú sút và diễn biến mốc phút ghi bàn (100% CPU < 2ms).
    """
    if not isinstance(match_data, dict):
        return ARCHETYPE_TACTICAL_CHESS
    sides = _extract_sides(match_data)
    if sides["home_score"] is None or sides["away_score"] is None:
        return ARCHETYPE_TACTICAL_CHESS
    primary, _, _ = _detect_archetype_signals(sides)
    return primary


def _build_efficiency_commentary(sides: Dict[str, Any]) -> str:
    h = sides["home_team"]
    a = sides["away_team"]
    hs = sides["home_score"]
    as_ = sides["away_score"]
    h_shots, a_shots = sides["home_shots"], sides["away_shots"]
    h_sot, a_sot = sides["home_sot"], sides["away_sot"]

    parts: List[str] = []
    if h_shots is not None and a_shots is not None:
        sot_bit = (
            f" (trúng đích {h_sot}–{a_sot})"
            if (h_sot is not None and a_sot is not None)
            else ""
        )
        parts.append(f"Thống kê dứt điểm {h} {h_shots}–{a_shots} {a}{sot_bit}.")
    elif h_sot is not None and a_sot is not None:
        parts.append(f"Số cú sút trúng đích đạt {h} {h_sot}–{a_sot} {a}.")

    if sides["winner_side"] == "home" and hs is not None and h_sot and h_sot > 0:
        conv = round((hs / h_sot) * 100.0)
        parts.append(f"{h} đạt hiệu suất chuyển hóa {hs}/{h_sot} cú sút trúng đích ({conv}%).")
    elif sides["winner_side"] == "away" and as_ is not None and a_sot and a_sot > 0:
        conv = round((as_ / a_sot) * 100.0)
        parts.append(f"{a} đạt hiệu suất chuyển hóa {as_}/{a_sot} cú sút trúng đích ({conv}%).")

    return " ".join(parts).strip()


def identify_turning_point(match_data: Optional[Dict[str, Any]]) -> str:
    """
    Xác định bước ngoặt then chốt của trận đấu từ timeline sự kiện & thống kê dứt điểm:
    - Thẻ đỏ xoay chuyển cục diện
    - Màn đáp trả chớp nhoáng <= 8 phút ngay sau bàn gỡ hòa (VD: 48' -> 51', chỉ trong 3 phút)
    - Bàn thắng cuối hiệp 1 (40'–45+')
    - Bàn kết liễu phút cuối (>= 85')
    - Cú đúp / hat-trick cá nhân
    - Kèm bình luận hiệu suất dứt điểm trúng đích khi có dữ liệu.
    """
    if not isinstance(match_data, dict):
        return ""
    sides = _extract_sides(match_data)
    events = sides["events"]
    if not events and sides["home_score"] is None:
        return ""

    points: List[str] = []

    # 1. Red card
    red_cards = [e for e in events if str(e.get("event_kind") or "").upper() == "RED_CARD"]
    if red_cards:
        rc = red_cards[0]
        team_note = f" ({rc['team_name']})" if rc.get("team_name") else ""
        points.append(
            f"Bước ngoặt thẻ đỏ ở phút {rc.get('minute_display') or str(rc.get('minute')) + chr(39)} "
            f"của {rc.get('player_name') or rc.get('player')}{team_note} làm thay đổi hoàn toàn cán cân quân số."
        )

    # 2. Rapid response after equalizer (e.g. Jackson 48' -> Jones 51', 3 phút!)
    fast_resp = _find_fast_equalizer_response(sides)
    if fast_resp is not None:
        eq = fast_resp["equalizer"]
        go = fast_resp["go_ahead"]
        delta = fast_resp["delta_min"]
        eq_m = eq.get("minute_display") or f"{eq.get('minute')}'"
        go_m = go.get("minute_display") or f"{go.get('minute')}'"
        eq_p = eq.get("player_name") or eq.get("player") or "đối thủ"
        go_p = go.get("player_name") or go.get("player") or "đội thắng"
        points.append(
            f"Bước ngoặt đáp trả tức thì chỉ trong {delta} phút ({eq_m} -> {go_m}): "
            f"ngay sau khi {eq_p} gỡ hòa ở phút {eq_m}, {go_p} lập tức ghi bàn tái lập thế dẫn trước ở phút {go_m}."
        )

    goals = [
        e for e in events
        if str(e.get("event_kind") or "GOAL").upper() in ("GOAL", "PENALTY_GOAL", "OWN_GOAL")
    ]

    # 3. Late winner >= 85'
    if goals:
        last_g = goals[-1]
        lm = int(_to_int(last_g.get("minute")) or 0)
        if lm >= 85:
            lp = last_g.get("player_name") or last_g.get("player")
            lmd = last_g.get("minute_display") or f"{lm}'"
            points.append(f"Đòn kết liễu kịch tính phút cuối của {lp} ({lmd}) định đoạt cục diện trận đấu.")

    # 4. Late 1st-half breakthrough (40' - 45+')
    late_h1 = [g for g in goals if 40 <= int(_to_int(g.get("minute")) or 0) <= 45]
    if late_h1 and not any("hiệp 1" in p for p in points):
        g1 = late_h1[0]
        p1 = g1.get("player_name") or g1.get("player")
        m1 = g1.get("minute_display") or f"{g1.get('minute')}'"
        points.append(f"Bàn thắng bản lề cuối hiệp 1 của {p1} ở phút {m1} tạo lợi thế tâm lý lớn trước giờ nghỉ.")

    # 5. Star brace / hat-trick
    scorer_counts = Counter(
        str(g.get("player_name") or g.get("player") or "").strip()
        for g in goals
        if str(g.get("event_kind") or "GOAL").upper() != "OWN_GOAL"
        and str(g.get("player_name") or g.get("player") or "").strip()
    )
    for player, cnt in scorer_counts.most_common(1):
        if cnt >= 2:
            label = "cú hat-trick" if cnt >= 3 else "cú đúp"
            p_mins = ", ".join(
                str(g.get("minute_display") or f"{g.get('minute')}'")
                for g in goals
                if str(g.get("player_name") or g.get("player") or "").strip() == player
            )
            points.append(f"Dấu ấn cá nhân chói sáng với {label} của {player} ({p_mins}).")

    # 6. Fallback single decisive goal if nothing else matched
    if not points and goals:
        dec = goals[-1]
        dp = dec.get("player_name") or dec.get("player")
        dm = dec.get("minute_display") or f"{dec.get('minute')}'"
        points.append(f"Khoảnh khắc định đoạt thế trận đến từ pha lập công của {dp} ở phút {dm}.")

    # Append shot-on-target efficiency note if available
    eff = _build_efficiency_commentary(sides)
    if eff:
        points.append(eff)

    return " ".join(points[:3]).strip()


class MatchNarrativeAnalyzer:
    """
    Bộ phân tích cốt truyện & chiến thuật trận đấu 100% CPU (< 10ms, 0% VRAM).
    """

    @staticmethod
    def classify_tactical_archetype(match_data: Optional[Dict[str, Any]]) -> str:
        return classify_tactical_archetype(match_data)

    @staticmethod
    def identify_turning_point(match_data: Optional[Dict[str, Any]]) -> str:
        return identify_turning_point(match_data)

    @classmethod
    def analyze(cls, match_data: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        t0 = time.perf_counter()
        if not isinstance(match_data, dict):
            return {
                "tactical_archetype": "",
                "secondary_archetypes": [],
                "turning_point": "",
                "efficiency_commentary": "",
                "narrative_insight": "",
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        sides = _extract_sides(match_data)
        if sides["home_score"] is None or sides["away_score"] is None:
            return {
                "tactical_archetype": "",
                "secondary_archetypes": [],
                "turning_point": "",
                "efficiency_commentary": "",
                "narrative_insight": "",
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        primary, secondary, signals = _detect_archetype_signals(sides)
        turning_point = identify_turning_point(match_data)
        efficiency = _build_efficiency_commentary(sides)

        # Compose rich narrative_insight surfacing BOTH primary tactical style AND rapid comeback/turning point
        insight_parts: List[str] = [
            f"Hình thái chiến thuật chủ đạo: {primary}."
        ]

        if "low_possession_win" in signals:
            lp = signals["low_possession_win"]
            w_p = int(lp["winner_poss"]) if float(lp["winner_poss"]).is_integer() else lp["winner_poss"]
            l_p = int(lp["loser_poss"]) if (lp["loser_poss"] is not None and float(lp["loser_poss"]).is_integer()) else lp["loser_poss"]
            insight_parts.append(
                f"{lp['winner']} giành chiến thắng đầy bản lĩnh dù chỉ cầm bóng {w_p}% so với {l_p}% của {lp['loser']}, "
                f"thể hiện hiệu quả vượt trội ở các tình huống chuyển đổi trạng thái nhanh và phòng ngự phản công sắc lẹm."
            )
        elif "total_dominance" in signals:
            td = signals["total_dominance"]
            w_p = int(td["winner_poss"]) if float(td["winner_poss"]).is_integer() else td["winner_poss"]
            insight_parts.append(
                f"{td['winner']} áp đặt thế trận toàn diện với {w_p}% thời lượng kiểm soát bóng, "
                f"bóp nghẹt khu trung tuyến và duy trì sức ép dứt điểm vượt trội."
            )

        if "fast_response" in signals:
            fr = signals["fast_response"]
            eq_m = fr["equalizer"].get("minute_display") or f"{fr['equalizer'].get('minute')}'"
            go_m = fr["go_ahead"].get("minute_display") or f"{fr['go_ahead'].get('minute')}'"
            insight_parts.append(
                f"Điểm nhấn bản lĩnh rượt đuổi: phản ứng đáp trả tức thì chỉ trong {fr['delta_min']} phút ({eq_m} -> {go_m}) "
                f"dập tắt đà hưng phấn của đối thủ ngay sau bàn gỡ hòa."
            )
        elif turning_point:
            insight_parts.append(turning_point)

        if efficiency and efficiency not in " ".join(insight_parts):
            insight_parts.append(efficiency)

        if secondary:
            insight_parts.append(f"Sắc thái bổ trợ: {'; '.join(secondary)}.")

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "tactical_archetype": primary,
            "secondary_archetypes": secondary,
            "turning_point": turning_point,
            "efficiency_commentary": efficiency,
            "narrative_insight": " ".join(insight_parts).strip(),
            "elapsed_ms": elapsed_ms,
        }


__all__ = [
    "ARCHETYPE_COUNTER_ATTACK",
    "ARCHETYPE_TOTAL_DOMINANCE",
    "ARCHETYPE_THRILLER_RESPONSE",
    "ARCHETYPE_LATE_DRAMA",
    "ARCHETYPE_TACTICAL_CHESS",
    "classify_tactical_archetype",
    "identify_turning_point",
    "MatchNarrativeAnalyzer",
]
