import React from 'react';
import { RoleTabs } from '../../components/RoleTabs';

export default function AdminLayout() {
  return (
    <RoleTabs
      role="admin"
      guard
      tabs={[
        { name: 'index', title: 'Overview', icon: 'grid' },
        { name: 'people', title: 'Verification', icon: 'shield' },
        { name: 'places', title: 'Meeting points', icon: 'pin' },
        { name: 'rides', title: 'Rides', icon: 'route' },
        { name: 'support', title: 'Support', icon: 'bell' },
      ]}
    />
  );
}
