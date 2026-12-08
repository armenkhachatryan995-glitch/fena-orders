import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { usePageHeadingFocus } from './usePageHeadingFocus';

function Page({ title }: { title: string }) {
  const heading = usePageHeadingFocus();
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      <Link to="/second">Go to second</Link>
      <Link to="/second?page=2">Go to page 2</Link>
    </>
  );
}

function renderPages() {
  render(
    <MemoryRouter
      initialEntries={['/']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route path="/" element={<Page title="First" />} />
        <Route path="/second" element={<Page title="Second" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('usePageHeadingFocus', () => {
  it('leaves focus alone on the first page that is loaded', () => {
    renderPages();
    expect(screen.getByRole('heading', { name: 'First' })).not.toHaveFocus();
  });

  it('moves focus to the heading of the page that was navigated to', async () => {
    renderPages();

    await userEvent.click(screen.getByRole('link', { name: 'Go to second' }));
    expect(screen.getByRole('heading', { name: 'Second' })).toHaveFocus();

    // Same page, new URL (pagination): the focused link is still there, but the
    // content it led to starts at the heading.
    await userEvent.click(screen.getByRole('link', { name: 'Go to page 2' }));
    expect(screen.getByRole('heading', { name: 'Second' })).toHaveFocus();
  });
});
