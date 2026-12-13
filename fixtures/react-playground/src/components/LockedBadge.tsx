import React from 'react';

export function LockedBadge({ label }: { label: string }) {
  return <span className="locked-badge">{label}</span>;
}
