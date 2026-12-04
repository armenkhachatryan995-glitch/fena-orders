import { useCallback } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Moves keyboard and screen-reader focus to a page's heading after navigation.
 * A single-page app swaps the content without a page load, so the browser
 * does not move focus: it stays on a link that may no longer exist (focus
 * falls to <body>) and nothing announces the new page.
 *
 * Use: `<h1 ref={usePageHeadingFocus()} tabIndex={-1}>`. `tabIndex={-1}` makes
 * the heading focusable by script without adding it to the Tab order.
 *
 * It is a callback ref, so it runs when the heading appears (also when that is
 * after a loading state) and again when the URL changes on the same page
 * (pagination). Nothing happens on the first page of a visit (the router's
 * key for it is "default"): there the browser's own start of the page is right.
 */
export function usePageHeadingFocus(): (heading: HTMLElement | null) => void {
  const { key } = useLocation();
  return useCallback(
    (heading: HTMLElement | null) => {
      if (heading && key !== 'default') heading.focus();
    },
    [key],
  );
}
