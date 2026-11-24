import React from 'react';
import { RoleTabs } from '../../../components/RoleTabs';

export default function PassengerTabs() {
  return (
    <RoleTabs
      role="passenger"
      tabs={[
        { name: 'index', title: 'My trips', icon: 'calendar' },
        { name: 'book', title: 'Book', icon: 'plus' },
        { name: 'find', title: 'Find rides', icon: 'search' },
        { name: 'requests', title: 'Requests', icon: 'swap' },
        { name: 'alerts', title: 'Alerts', icon: 'bell', badge: 'unread' },
        { name: 'profile', title: 'Profile', icon: 'user' },
      ]}
    />
  );
}
