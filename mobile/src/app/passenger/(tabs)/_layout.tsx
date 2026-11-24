import React from 'react';
import { RoleTabs } from '../../../components/RoleTabs';

export default function PassengerTabs() {
  return (
    <RoleTabs
      role="passenger"
      tabs={[
        { name: 'index', title: 'My trips', glyph: '◷' },
        { name: 'book', title: 'Book', glyph: '＋' },
        { name: 'find', title: 'Find rides', glyph: '⌕' },
        { name: 'requests', title: 'Requests', glyph: '⇄' },
        { name: 'alerts', title: 'Alerts', glyph: '◉', badge: 'unread' },
        { name: 'profile', title: 'Profile', glyph: '◯' },
      ]}
    />
  );
}
