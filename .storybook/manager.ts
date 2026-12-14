import { addons } from 'storybook/manager-api';
import { create } from 'storybook/theming/create';

const BRAND_TITLE = 'Wedding Platform Storybook';

addons.setConfig({
  theme: create({
    base: 'light',
    brandTitle: BRAND_TITLE,
    brandUrl: 'https://github.com/fderuiter/wedding_website',
    brandTarget: '_blank',
  }),
});

if (typeof document !== 'undefined') {
  const applyBrandedTitle = () => {
    const current = document.title.trim();
    if (!current || current === 'Storybook' || current === 'storybook - Storybook') {
      document.title = BRAND_TITLE;
    } else if (current.endsWith('⋅ Storybook')) {
      document.title = `${current.slice(0, -'Storybook'.length)}${BRAND_TITLE}`;
    } else if (!current.includes(BRAND_TITLE)) {
      document.title = `${current} ⋅ ${BRAND_TITLE}`;
    }
  };

  applyBrandedTitle();
  const titleEl = document.querySelector('title');
  if (titleEl) {
    new MutationObserver(applyBrandedTitle).observe(titleEl, { childList: true });
  }
}
