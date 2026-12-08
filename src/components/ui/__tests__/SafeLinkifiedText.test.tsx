import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { SafeLinkifiedText } from '../SafeLinkifiedText';

describe('SafeLinkifiedText', () => {
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
  });

  it('renders clickable external URLs, emails, and phone numbers with safe attributes', () => {
    render(
      <SafeLinkifiedText
        text="Reserve the shuttle at https://napaairporter.example.com. Email travel@janeandjohn.example.com or call (707) 555-0194."
      />
    );

    const urlLink = screen.getByRole('link', { name: 'https://napaairporter.example.com' });
    expect(urlLink).toHaveAttribute('href', 'https://napaairporter.example.com');
    expect(urlLink).toHaveAttribute('target', '_blank');
    expect(urlLink).toHaveAttribute('rel', 'noopener noreferrer');

    const emailLink = screen.getByRole('link', { name: 'travel@janeandjohn.example.com' });
    expect(emailLink).toHaveAttribute('href', 'mailto:travel@janeandjohn.example.com');
    expect(emailLink).not.toHaveAttribute('target');
    expect(emailLink).not.toHaveAttribute('rel');

    const phoneLink = screen.getByRole('link', { name: '(707) 555-0194' });
    expect(phoneLink).toHaveAttribute('href', 'tel:7075550194');
    expect(phoneLink).not.toHaveAttribute('target');
    expect(phoneLink).not.toHaveAttribute('rel');
  });

  it('applies withBasePath only to internal root-relative paths and leaves mailto/tel untouched', () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    render(
      <SafeLinkifiedText
        text="Check /things-to-do or #accommodations, email help@example.com, or call 555-234-5678."
      />
    );

    expect(screen.getByRole('link', { name: '/things-to-do' })).toHaveAttribute(
      'href',
      '/wedding_website/demo/things-to-do'
    );
    expect(screen.getByRole('link', { name: '#accommodations' })).toHaveAttribute(
      'href',
      '#accommodations'
    );
    expect(screen.getByRole('link', { name: 'help@example.com' })).toHaveAttribute(
      'href',
      'mailto:help@example.com'
    );
    expect(screen.getByRole('link', { name: '555-234-5678' })).toHaveAttribute(
      'href',
      'tel:5552345678'
    );
  });

  it('strips dangerous HTML and unsafe URI schemes and returns null for empty input', () => {
    const { container, rerender } = render(
      <SafeLinkifiedText text='Click javascript:alert(1) or <script>alert(2)</script>safe text' />
    );

    expect(container.querySelector('script')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(container).toHaveTextContent('safe text');

    rerender(<SafeLinkifiedText text="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('forwards ref and merges custom className', () => {
    const spanRef = React.createRef<HTMLSpanElement>();
    render(<SafeLinkifiedText ref={spanRef} className="custom-wrapper" text="Plain travel note" />);

    expect(spanRef.current).toBeInstanceOf(HTMLSpanElement);
    expect(spanRef.current).toHaveClass('custom-wrapper');
  });
});
