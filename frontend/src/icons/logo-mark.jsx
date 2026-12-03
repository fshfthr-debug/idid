import React from 'react';
import { ReactComponent as BrandShield } from './brand-mark.svg';

export default function LogoMark({ className = '' }) {
  return <BrandShield className={className} aria-hidden="true" focusable="false" />;
}
