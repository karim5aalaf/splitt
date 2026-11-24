import React from 'react';
import { RoleTabs } from '../../components/RoleTabs';

export default function AdminLayout() {
  return (
    <RoleTabs
      role="admin"
      guard
      tabs={[
        { name: 'index', title: 'Overview', glyph: '▦' },
        { name: 'people', title: 'Verification', glyph: '✓' },
        { name: 'places', title: 'Checkpoints', glyph: '⌖' },
        { name: 'rides', title: 'Rides', glyph: '◷' },
      ]}
    />
  );
}
