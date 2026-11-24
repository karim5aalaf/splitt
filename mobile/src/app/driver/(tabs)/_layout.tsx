import React from 'react';
import { RoleTabs } from '../../../components/RoleTabs';

export default function DriverTabs() {
  return (
    <RoleTabs
      role="driver"
      tabs={[
        { name: 'index', title: 'Ride requests', icon: 'search' },
        { name: 'rides', title: 'My rides', icon: 'car' },
        { name: 'earnings', title: 'Earnings', icon: 'cash' },
        { name: 'alerts', title: 'Alerts', icon: 'bell', badge: 'unread' },
        { name: 'profile', title: 'Profile', icon: 'user' },
      ]}
    />
  );
}
