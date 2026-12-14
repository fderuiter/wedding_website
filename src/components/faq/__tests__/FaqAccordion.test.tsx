import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import FaqAccordion, { type FAQItemInput } from '../FaqAccordion';

expect.extend(toHaveNoViolations);

describe('FaqAccordion Component', () => {
  const sampleFaqs: FAQItemInput[] = [
    {
      id: 'faq-1',
      type: 'FAQ',
      tags: ['homepage'],
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      data: {
        question: 'What is the dress code?',
        answer: 'Black tie optional. Please wear formal attire.',
        category: 'Dress Code',
        categoryTags: undefined,
        keywords: ['attire', 'clothing', 'suits', 'dresses'],
      },
    },
    {
      id: 'faq-2',
      type: 'FAQ',
      tags: ['homepage'],
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      data: {
        question: 'Is transportation provided to the venue?',
        answer: 'Yes, shuttles will run every 15 minutes from the partner hotels.',
        category: 'Travel',
        categoryTags: undefined,
        keywords: ['shuttle', 'bus', 'parking'],
      },
    },
    {
      id: 'faq-3',
      type: 'FAQ',
      tags: ['homepage'],
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      data: {
        question: 'Can I bring a plus one?',
        answer: 'Please check your invitation for plus one details.',
        categoryTags: undefined,
        keywords: undefined,
        // Uncategorized legacy item - should default to General
      },
    },
  ];

  it('renders accordion items with correct ARIA attributes', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    expect(trigger1).toBeInTheDocument();
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
    
    const controlsId = trigger1.getAttribute('aria-controls');
    expect(controlsId).toBe('faq-answer-faq-1');

    // Panel is closed initially
    expect(screen.queryByText(/black tie optional/i)).not.toBeInTheDocument();
  });

  it('expands and collapses individual accordion items on click', async () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    
    // Click to expand
    fireEvent.click(trigger1);
    expect(trigger1).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();

    // Click to collapse
    fireEvent.click(trigger1);
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
  });

  it('expands all and collapses all items using toggle controls', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const expandAllBtn = screen.getByRole('button', { name: /expand all faq items/i });
    const collapseAllBtn = screen.getByRole('button', { name: /collapse all faq items/i });

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    const trigger2 = screen.getByRole('button', { name: /transportation provided/i });
    const trigger3 = screen.getByRole('button', { name: /plus one\?/i });

    // Click Expand All
    fireEvent.click(expandAllBtn);
    expect(trigger1).toHaveAttribute('aria-expanded', 'true');
    expect(trigger2).toHaveAttribute('aria-expanded', 'true');
    expect(trigger3).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();

    // Click Collapse All
    fireEvent.click(collapseAllBtn);
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
    expect(trigger2).toHaveAttribute('aria-expanded', 'false');
    expect(trigger3).toHaveAttribute('aria-expanded', 'false');
  });

  it('filters visible FAQ items when category pills are toggled', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    expect(screen.getByRole('group', { name: 'Filter FAQs by category' })).toBeInTheDocument();

    // Checkbox rendered by CategoryFilter
    const dressCodeCheckbox = screen.getByRole('checkbox', { name: /dress code/i });
    expect(dressCodeCheckbox).toBeInTheDocument();

    // Toggle Dress Code category checkbox
    fireEvent.click(dressCodeCheckbox);

    // Only Dress Code question should be visible
    expect(screen.getByText(/what is the dress code\?/i)).toBeInTheDocument();
    expect(screen.queryByText(/transportation provided/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/plus one\?/i)).not.toBeInTheDocument();
  });

  it('filters FAQs in real time based on search input query', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });

    // Search for "shuttle"
    fireEvent.change(searchInput, { target: { value: 'shuttle' } });

    // Only transportation question matches
    expect(screen.getByText(/transportation provided/i)).toBeInTheDocument();
    expect(screen.queryByText(/what is the dress code\?/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/plus one\?/i)).not.toBeInTheDocument();

    // Auto-expanded when searching
    expect(screen.getByText(/shuttles will run every 15 minutes/i)).toBeInTheDocument();
  });

  it('defaults uncategorized legacy FAQs to General category', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    // General category checkbox should exist for uncategorized legacy items
    const generalCheckbox = screen.getByRole('checkbox', { name: /general/i });
    expect(generalCheckbox).toBeInTheDocument();

    // Select General category filter
    fireEvent.click(generalCheckbox);

    // Only legacy plus one question should be visible
    expect(screen.getByText(/plus one\?/i)).toBeInTheDocument();
    expect(screen.queryByText(/what is the dress code\?/i)).not.toBeInTheDocument();
  });

  it('supports keyboard navigation across accordion triggers with arrow keys', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const btn1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    const btn2 = screen.getByRole('button', { name: /transportation provided/i });

    btn1.focus();
    expect(document.activeElement).toBe(btn1);

    // Press ArrowDown -> moves focus to btn2
    fireEvent.keyDown(btn1, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(btn2);

    // Press ArrowUp -> moves focus back to btn1
    fireEvent.keyDown(btn2, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(btn1);
  });

  it('renders empty state when no FAQs match search query', () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });
    fireEvent.change(searchInput, { target: { value: 'nonexistentquery123' } });

    expect(screen.getByText(/no matching faqs found/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear search & filters/i })).toBeInTheDocument();
  });

  it('filters out hidden FAQs (isVisible: false), renders sanitized links in answers without raw HTML, and passes axe', async () => {
    const richFaqs: FAQItemInput[] = [
      {
        id: 'faq-links',
        type: 'FAQ',
        tags: ['FAQ'],
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        data: {
          question: 'How do we book hotel rooms or contact the couple?',
          answer:
            'Book at https://hotel.example.com/block, view [Wedding Registry](/registry), email hosts@example.com, or call +1 (555) 222-3333. <script>alert("xss")</script> [Malicious](javascript:alert(1))',
          category: 'Travel',
          categoryTags: undefined,
          keywords: undefined,
          isVisible: true,
        },
      },
      {
        id: 'faq-hidden',
        type: 'FAQ',
        tags: ['FAQ'],
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        data: {
          question: 'Hidden draft question?',
          answer: 'Should not appear on public accordion.',
          category: 'General',
          categoryTags: undefined,
          keywords: undefined,
          isVisible: false,
        },
      },
    ];

    const { container } = render(<FaqAccordion faqs={richFaqs} />);

    expect(screen.queryByText(/hidden draft question\?/i)).not.toBeInTheDocument();

    const trigger = screen.getByRole('button', {
      name: /how do we book hotel rooms or contact the couple\?/i,
    });
    fireEvent.click(trigger);

    const extLink = screen.getByRole('link', { name: 'https://hotel.example.com/block' });
    expect(extLink).toHaveAttribute('href', 'https://hotel.example.com/block');
    expect(extLink).toHaveAttribute('target', '_blank');
    expect(extLink).toHaveAttribute('rel', 'noopener noreferrer');

    const registryLink = screen.getByRole('link', { name: 'Wedding Registry' });
    expect(registryLink).toHaveAttribute('href', '/registry');
    expect(registryLink).not.toHaveAttribute('target');

    const emailLink = screen.getByRole('link', { name: 'hosts@example.com' });
    expect(emailLink).toHaveAttribute('href', 'mailto:hosts@example.com');

    const telLink = screen.getByRole('link', { name: '+1 (555) 222-3333' });
    expect(telLink).toHaveAttribute('href', 'tel:+15552223333');

    expect(container.innerHTML).not.toContain('<script>');
    expect(container.innerHTML).not.toContain('javascript:');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('allows collapsing and re-expanding individual items during active search with accurate ARIA and panel visibility', async () => {
    const { container } = render(<FaqAccordion faqs={sampleFaqs} />);

    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });
    fireEvent.change(searchInput, { target: { value: 'shuttle' } });

    const trigger2 = screen.getByRole('button', { name: /transportation provided/i });
    expect(trigger2).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/shuttles will run every 15 minutes/i)).toBeInTheDocument();

    // Collapse the matching item during active search
    fireEvent.click(trigger2);
    expect(trigger2).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => {
      expect(screen.queryByText(/shuttles will run every 15 minutes/i)).not.toBeInTheDocument();
    });
    expect(await axe(container)).toHaveNoViolations();

    // Re-expand the matching item during active search
    fireEvent.click(trigger2);
    expect(trigger2).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/shuttles will run every 15 minutes/i)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports Collapse All and Expand All during active search', async () => {
    const { container } = render(<FaqAccordion faqs={sampleFaqs} />);

    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });
    // Matches faq-1 ("Please wear formal attire.") and faq-3 ("Please check your invitation...")
    fireEvent.change(searchInput, { target: { value: 'please' } });

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    const trigger3 = screen.getByRole('button', { name: /plus one\?/i });
    const expandAllBtn = screen.getByRole('button', { name: /expand all faq items/i });
    const collapseAllBtn = screen.getByRole('button', { name: /collapse all faq items/i });

    expect(trigger1).toHaveAttribute('aria-expanded', 'true');
    expect(trigger3).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();
    expect(screen.getByText(/check your invitation/i)).toBeInTheDocument();

    // Collapse All during active search
    fireEvent.click(collapseAllBtn);
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
    expect(trigger3).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => {
      expect(screen.queryByText(/black tie optional/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/check your invitation/i)).not.toBeInTheDocument();
    });
    expect(await axe(container)).toHaveNoViolations();

    // Expand All during active search
    fireEvent.click(expandAllBtn);
    expect(trigger1).toHaveAttribute('aria-expanded', 'true');
    expect(trigger3).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();
    expect(screen.getByText(/check your invitation/i)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('preserves search overrides on trailing whitespace edits and resets overrides when trimmed query changes', async () => {
    render(<FaqAccordion faqs={sampleFaqs} />);

    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });
    fireEvent.change(searchInput, { target: { value: 'please' } });

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    expect(trigger1).toHaveAttribute('aria-expanded', 'true');

    // Collapse faq-1 during search
    fireEvent.click(trigger1);
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => {
      expect(screen.queryByText(/black tie optional/i)).not.toBeInTheDocument();
    });

    // Adding trailing whitespace does not change trimmed query -> override preserved
    fireEvent.change(searchInput, { target: { value: 'please   ' } });
    expect(trigger1).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/black tie optional/i)).not.toBeInTheDocument();

    // Changing trimmed query resets overrides and auto-expands matching items again
    fireEvent.change(searchInput, { target: { value: 'dress' } });
    const trigger1AfterNewQuery = screen.getByRole('button', { name: /what is the dress code\?/i });
    expect(trigger1AfterNewQuery).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();
  });

  it('restores pre-search openItemIds when clearing search via clear button or empty-state reset', async () => {
    const { container } = render(<FaqAccordion faqs={sampleFaqs} />);

    const trigger1 = screen.getByRole('button', { name: /what is the dress code\?/i });
    const trigger2 = screen.getByRole('button', { name: /transportation provided/i });
    const trigger3 = screen.getByRole('button', { name: /plus one\?/i });

    // Open faq-1 before searching
    fireEvent.click(trigger1);
    expect(trigger1).toHaveAttribute('aria-expanded', 'true');
    expect(trigger2).toHaveAttribute('aria-expanded', 'false');
    expect(trigger3).toHaveAttribute('aria-expanded', 'false');

    // Search and collapse all during search
    const searchInput = screen.getByRole('searchbox', { name: /search faqs/i });
    fireEvent.change(searchInput, { target: { value: 'please' } });
    fireEvent.click(screen.getByRole('button', { name: /collapse all faq items/i }));
    expect(screen.getByRole('button', { name: /what is the dress code\?/i })).toHaveAttribute('aria-expanded', 'false');

    // Clear search via clear button -> pre-search openItemIds restored (faq-1 open, faq-2 & faq-3 closed)
    fireEvent.click(screen.getByRole('button', { name: /clear search query/i }));
    expect(screen.getByRole('button', { name: /what is the dress code\?/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /transportation provided/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /plus one\?/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();

    // Search for a non-matching query to trigger empty state, then reset via empty-state button
    fireEvent.change(searchInput, { target: { value: 'nonexistentquery123' } });
    expect(screen.getByText(/no matching faqs found/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /clear search & filters/i }));
    expect(screen.getByRole('button', { name: /what is the dress code\?/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /transportation provided/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /plus one\?/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/black tie optional/i)).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });
});
