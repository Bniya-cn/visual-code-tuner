import React from 'react';

export interface FeatureCardProps {
  title: string;
  desc: string;
  className?: string;
  style?: React.CSSProperties;
}

export function FeatureCard({ title, desc, className = '', style }: FeatureCardProps) {
  return (
    <div className={`feature-card ${className}`.trim()} style={style}>
      <h3 style={{ margin: '0 0 8px 0' }}>{title}</h3>
      <p style={{ margin: 0, color: '#475569' }}>{desc}</p>
    </div>
  );
}
