import React from 'react';
import { cn } from '@/utils/cn';

export type IconName =
  | 'X'
  | 'Loader2'
  | 'Camera'
  | 'Users'
  | 'Map'
  | 'Cloud'
  | 'MapPin'
  | 'Globe'
  | 'Eye'
  | 'EyeOff'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'ExternalLink'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ChevronDown'
  | 'Search'
  | 'SearchX'
  | 'Sun'
  | 'Moon'
  | 'Monitor'
  | 'CloudRain'
  | 'CloudSnow'
  | 'Wind'
  | 'Droplets'
  | 'Thermometer'
  | 'ChevronLeft'
  | 'ChevronRight'
  | 'Menu'
  | 'DragHandle'
  | 'Spinner'
  | 'AlertTriangle'
  | 'Info'
  | 'Share2'
  | 'Copy'
  | 'Check'
  | 'Tag'
  | 'Gift'
  | 'Calendar'
  | 'Clock'
  | 'Truck'
  | 'UploadCloud'
  | 'Upload'
  | 'Download'
  | 'HelpCircle'
  | 'Mail'
  | 'Phone'
  | 'Image'
  | 'RotateCw'
  | 'ImageOff'
  | 'Star'
  | 'Smartphone'
  | 'Lock'
  | 'Printer'
  | 'Heart'
  | 'HeartCrack';

interface IconProps extends React.ComponentPropsWithRef<'svg'> {
  name: IconName;
  size?: number | string;
}

export function Icon({
  name,
  size,
  width,
  height,
  className,
  'aria-hidden': ariaHidden,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  role,
  ref,
  ...props
}: IconProps) {
  const hasLabel = Boolean(ariaLabel || ariaLabelledby);
  const resolvedAriaHidden = ariaHidden !== undefined ? ariaHidden : hasLabel ? undefined : 'true';
  const resolvedRole = role ?? (hasLabel ? 'img' : undefined);

  const commonProps = {
    ref,
    xmlns: 'http://www.w3.org/2000/svg',
    width: size ?? width ?? '24',
    height: size ?? height ?? '24',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '2',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: cn(className),
    'aria-hidden': resolvedAriaHidden,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledby,
    role: resolvedRole,
    ...props
  };

  switch (name) {
    case 'X':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      );
    case 'Loader2':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M21 12a9 9 0 1 1-6.219-8.56" />
        </svg>
      );
    case 'Camera':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z" />
          <circle cx="12" cy="13" r="3" />
        </svg>
      );
    case 'Users':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <path d="M16 3.128a4 4 0 0 1 0 7.744" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <circle cx="9" cy="7" r="4" />
        </svg>
      );
    case 'Map':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" />
          <path d="M15 5.764v15" />
          <path d="M9 3.236v15" />
        </svg>
      );
    case 'Cloud':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
        </svg>
      );
    case 'MapPin':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
          <circle cx="12" cy="10" r="3" />
        </svg>
      );
    case 'Globe':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
          <path d="M2 12h20" />
        </svg>
      );
    case 'Eye':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case 'EyeOff':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
          <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
          <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
          <path d="m2 2 20 20" />
        </svg>
      );
    case 'ArrowLeft':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        </svg>
      );
    case 'ArrowRight':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M5 12h14" />
          <path d="m12 5 7 7-7 7" />
        </svg>
      );
    case 'ExternalLink':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M15 3h6v6" />
          <path d="M10 14 21 3" />
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
        </svg>
      );
    case 'ArrowUp':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m5 12 7-7 7 7" />
          <path d="M12 19V5" />
        </svg>
      );
    case 'ArrowDown':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M12 5v14" />
          <path d="m19 12-7 7-7-7" />
        </svg>
      );
    case 'ChevronDown':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      );
    case 'Search':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      );
    case 'SearchX':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m13.5 8.5-5 5" />
          <path d="m8.5 8.5 5 5" />
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      );
    case 'Sun':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>
      );
    case 'Moon':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      );
    case 'Monitor':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="20" height="14" x="2" y="3" rx="2" />
          <line x1="8" x2="16" y1="21" y2="21" />
          <line x1="12" x2="12" y1="17" y2="21" />
        </svg>
      );
    case 'CloudRain':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" />
          <path d="M16 14v6" />
          <path d="M8 14v6" />
          <path d="M12 16v6" />
        </svg>
      );
    case 'CloudSnow':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" />
          <path d="M8 15h.01" />
          <path d="M8 19h.01" />
          <path d="M12 17h.01" />
          <path d="M12 21h.01" />
          <path d="M16 15h.01" />
          <path d="M16 19h.01" />
        </svg>
      );
    case 'Wind':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M12.8 19.6A2 2 0 1 0 14 16H2" />
          <path d="M17.5 8a2.5 2.5 0 1 1 2 4H2" />
          <path d="M9.8 4.4A2 2 0 1 1 11 8H2" />
        </svg>
      );
    case 'Droplets':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z" />
          <path d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97" />
        </svg>
      );
    case 'Thermometer':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />
        </svg>
      );
    case 'ChevronLeft':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m15 18-6-6 6-6" />
        </svg>
      );
    case 'ChevronRight':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m9 18 6-6-6-6" />
        </svg>
      );
    case 'Menu':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      );
    case 'DragHandle':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M4 8h16M4 16h16" />
        </svg>
      );
    case 'Spinner':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
        </svg>
      );
    case 'AlertTriangle':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
      );
    case 'Info':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </svg>
      );
    case 'Share2':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
          <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
        </svg>
      );
    case 'Copy':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
          <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </svg>
      );
    case 'Check':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case 'Tag':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M12 2H2v10l11.29 11.29a1 1 0 0 0 1.41 0l7.59-7.59a1 1 0 0 0 0-1.41z" />
          <path d="M7 7h.01" />
        </svg>
      );
    case 'Gift':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect x="3" y="8" width="18" height="4" rx="1" />
          <path d="M12 8v13" />
          <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
          <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 4.8 0 0 1 12 8a4.8 4.8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
        </svg>
      );
    case 'Calendar':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M16 2v4" />
          <path d="M8 2v4" />
          <path d="M3 10h18" />
        </svg>
      );
    case 'Truck':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
          <path d="M15 18H9" />
          <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
          <circle cx="7" cy="18" r="2" />
          <circle cx="17" cy="18" r="2" />
        </svg>
      );
    case 'UploadCloud':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" />
          <path d="M12 12v9" />
          <path d="m16 16-4-4-4 4" />
        </svg>
      );
    case 'Upload':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" x2="12" y1="3" y2="15" />
        </svg>
      );
    case 'Download':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" x2="12" y1="15" y2="3" />
        </svg>
      );
    case 'HelpCircle':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="12" cy="12" r="10" />
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
      );
    case 'Mail':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="20" height="16" x="2" y="4" rx="2" />
          <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
        </svg>
      );
    case 'Phone':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      );
    case 'Image':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
        </svg>
      );
    case 'RotateCw':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      );
    case 'ImageOff':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <line x1="2" x2="22" y1="2" y2="22" />
          <path d="M10.41 10.41a2 2 0 1 1-2.83-2.83" />
          <line x1="13.5" x2="6" y1="13.5" y2="21" />
          <rect width="18" height="18" x="3" y="3" rx="2" />
        </svg>
      );
    case 'Star':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
      );
    case 'Smartphone':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
          <path d="M12 18h.01" />
        </svg>
      );
    case 'Lock':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      );
    case 'Printer':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
          <path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6" />
          <rect x="6" y="14" width="12" height="8" rx="1" />
        </svg>
      );
    case 'Heart':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </svg>
      );
    case 'HeartCrack':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <path d="M12 20.5s-7-4.5-8.5-9.2C2.3 7.7 4.7 4.5 8 4.5c1.8 0 3.2.9 4 2.2.8-1.3 2.2-2.2 4-2.2 3.3 0 5.7 3.2 4.5 6.8-1.5 4.7-8.5 9.2-8.5 9.2Z" />
          <path d="M12 6.7 10.5 11l3 2.5L11.8 18" />
        </svg>
      );
    case 'Clock':
      return (
        <svg {...(commonProps as React.SVGProps<SVGSVGElement>)}>
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
      );
    default:
      return null;
  }
}
