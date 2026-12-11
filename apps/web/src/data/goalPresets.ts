/**
 * Quick-start goal templates for new website audits.
 * These templates provide suggested testing goals — users must enter their own website URL.
 * No example URLs are included to ensure AutoQA remains a real-data-only platform.
 */
export interface GoalPreset {
  label: string;
  goal: string;
}

export const GOAL_PRESETS: readonly GoalPreset[] = [
  {
    label: 'Login Page',
    goal: 'Check the login form works correctly with validation, error messages, and successful sign-in.',
  },
  {
    label: 'Shopping Cart',
    goal: 'Test adding items to cart, applying discounts, and updating quantities to ensure prices calculate correctly.',
  },
  {
    label: 'Mobile View',
    goal: 'Check the site works well on mobile screens, with accessible navigation and no layout issues.',
  },
];
