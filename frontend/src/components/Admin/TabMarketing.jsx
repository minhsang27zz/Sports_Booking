import React from 'react';
import AutoMarketingAI from '../../pages/admin/AutoMarketingAI';

export default function TabMarketing({
  branches = [],
  fields = [],
  initialSubTab = 'campaigns',
  initialViewMode = 'list',
  openTrigger = 0,
}) {
  return (
    <AutoMarketingAI
      branches={branches}
      fields={fields}
      initialSubTab={initialSubTab}
      initialViewMode={initialViewMode}
      openTrigger={openTrigger}
    />
  );
}
