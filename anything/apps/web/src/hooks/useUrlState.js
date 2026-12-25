import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { param, readUrlState, writeUrlState } from "@/utils/urlState";

export { param };

// React Router does not queue search-param updates: a second change made
// before the first has rendered would start from the old URL and undo it.
// Remember the newest query string written from the current location. Shared
// by every useUrlState on the page, because they all write the same URL.
// Matched on the location object, not location.key: Back returns to an old
// key, but always gives a new object.
let pending = null; // { location, search, push }

/**
 * Page state kept in the query string, so it survives a refresh.
 *
 *   const [state, setState, { invalid }] = useUrlState({
 *     tenant: param.int(),
 *     from: param.date(() => kampalaMonthRange().from),
 *     archived: param.bool(false),
 *   });
 *   setState({ tenant: 425 }, { push: true }); // default: replace
 *
 * Only values that differ from their default are written. Set a key to
 * `undefined` to go back to its default. Change several keys in one call.
 * `invalid` lists keys whose URL value could not be read.
 */
export function useUrlState(schema) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const search = searchParams.toString();

  const latest = useRef(null);
  latest.current = { schema, search, setSearchParams, location };

  // Stable, so it is safe in dependency lists and late callbacks.
  const setState = useCallback((patch, { push = false } = {}) => {
    const now = latest.current;
    const queued = pending?.location === now.location ? pending : null;
    const base = queued ? queued.search : now.search;
    const next = writeUrlState(now.schema, base, patch);
    if (next === base) return;

    // A push followed at once by a replace must still add a history entry.
    const shouldPush = push || queued?.push === true;
    pending = { location: now.location, search: next, push: shouldPush };
    now.setSearchParams(new URLSearchParams(next), {
      replace: !shouldPush,
      preventScrollReset: true,
    });
  }, []);

  const { state, invalid } = readUrlState(schema, search);
  return [state, setState, { invalid }];
}

/**
 * Text for a search box: updates at once on screen, and in the URL once
 * typing stops.
 *
 *   const [text, setText, resetText] = useDebouncedUrlText(state.q, (q) =>
 *     setState({ q }),
 *   );
 *
 * `resetText(value)` changes the box and drops any unsaved typing; use it
 * when another control clears the search.
 */
export function useDebouncedUrlText(urlValue, commit, delay = 300) {
  const [text, setLocalText] = useState(urlValue);
  const timer = useRef(null);
  const lastCommitted = useRef(urlValue);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const setText = useCallback(
    (value) => {
      setLocalText(value);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        lastCommitted.current = value;
        commitRef.current(value);
      }, delay);
    },
    [delay],
  );

  const resetText = useCallback((value = "") => {
    clearTimeout(timer.current);
    lastCommitted.current = value;
    setLocalText(value);
  }, []);

  // The URL changed some other way (Back / Forward): follow it.
  useEffect(() => {
    if (urlValue !== lastCommitted.current) resetText(urlValue);
  }, [urlValue, resetText]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return [text, setText, resetText];
}
