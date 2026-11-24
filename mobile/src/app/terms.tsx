import { Redirect } from 'expo-router';
import React from 'react';

/** Old link: the Terms now live with the other legal documents. */
export default function Terms() {
  return <Redirect href="/legal/terms" />;
}
