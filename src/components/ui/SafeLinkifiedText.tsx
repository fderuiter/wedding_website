import React from 'react';
import { tokenizeSafeLinks } from '@/utils/linkifyText';
import { withBasePath } from '@/lib/basePath';
import { cn } from '@/utils/cn';

export interface SafeLinkifiedTextProps extends React.ComponentPropsWithRef<'span'> {
  text?: string | null;
  linkClassName?: string;
}

/**
 * Safely renders plain text containing URLs, email addresses, phone numbers,
 * markdown links, or internal paths as accessible, clickable anchor elements.
 *
 * Strips unsafe HTML and URI schemes via `tokenizeSafeLinks` and applies
 * `withBasePath` strictly to root-relative `/` paths so `mailto:` and `tel:`
 * links remain intact on mobile devices.
 */
export function SafeLinkifiedText({
  text,
  className,
  linkClassName,
  ref,
  ...props
}: SafeLinkifiedTextProps) {
  const tokens = tokenizeSafeLinks(text);
  if (tokens.length === 0) {
    return null;
  }

  return (
    <span ref={ref} className={cn(className)} {...props}>
      {tokens.map((token, idx) => {
        if (token.type === 'link') {
          const isInternalPath =
            token.href.startsWith('/') && !token.href.startsWith('//');
          const resolvedHref = isInternalPath
            ? withBasePath(token.href)
            : token.href;
          const isTelLink = resolvedHref.toLowerCase().startsWith('tel:');

          return (
            <a
              key={`safe-link-${idx}-${resolvedHref}`}
              href={resolvedHref}
              target={token.isExternal ? '_blank' : undefined}
              rel={token.isExternal ? 'noopener noreferrer' : undefined}
              className={cn(
                'underline underline-offset-2 font-medium text-[var(--color-primary-text,var(--color-primary,#B91C1C))] dark:text-red-300 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm',
                isTelLink ? 'whitespace-nowrap' : 'break-all',
                linkClassName
              )}
            >
              {token.label}
            </a>
          );
        }

        return <React.Fragment key={`safe-text-${idx}`}>{token.value}</React.Fragment>;
      })}
    </span>
  );
}
