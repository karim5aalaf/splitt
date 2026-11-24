import React from 'react';
import { RoleTabs } from '../../../components/RoleTabs';

export default function DriverTabs() {
  return (
    <RoleTabs
      role="driver"
      tabs={[
        { name: 'index', title: 'Ride requests', glyph: '⌕' },
        { name: 'rides', title: 'My rides', glyph: '◷' },
        { name: 'earnings', title: 'Earnings', glyph: '£' },
        { name: 'alerts', title: 'Alerts', glyph: '◉', badge: 'unread' },
        { name: 'profile', title: 'Profile', glyph: '◯' },
      ]}
    />
  );
}
