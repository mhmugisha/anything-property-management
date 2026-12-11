"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useCombobox } from "downshift";
import { ChevronDown, X } from "lucide-react";

/**
 * SearchSelect — shared type-to-search picker (replaces long <select>s).
 *
 * Behaves like a native <select> whose list can be narrowed by typing:
 *   - Only entries from the list (items, allOption, extraOptions) can be
 *     chosen. Typing never changes the value; leaving the field (blur,
 *     Tab, Escape, outside click) puts back the label of the current value.
 *   - Case-insensitive match anywhere in label or sublabel.
 *   - Keyboard: ↑/↓ to move, Enter to choose, Escape to close and restore.
 *   - Menu is portalled to document.body with fixed positioning, so modals
 *     and scrolling containers cannot clip it.
 *   - `required` blocks the parent form's submit (via a hidden, validatable
 *     input) and shows a message under the field.
 *
 * Props
 *   items            [{ id, label, sublabel? }]   ids are compared as strings
 *   value            string id, or "" for none
 *   onChange(id)     called with the chosen id as a string
 *   placeholder      shown when nothing is chosen
 *   allOption        { value, label } e.g. { value: "", label: "All Properties" }
 *   extraOptions     [{ value, label, sublabel? }] e.g. { value: "unassigned", label: "Unassigned" }
 *   required         block form submit while empty
 *   requiredMessage  message shown when the form submit is blocked
 *   disabled
 *   disabledPlaceholder  placeholder while disabled, e.g. "Select landlord first…"
 *   name             submitted with the parent form (the chosen id)
 *   id               id of the text input (use with <label htmlFor>)
 *   ariaLabel        accessible name when there is no <label htmlFor>
 *   onSearch(text)   optional async server search → Promise<items>; debounced
 *   searchDelay      debounce in ms for onSearch (default 300)
 *   selectedLabel    label for `value` when it is not in `items` (server search)
 *   className        extra classes for the text input (e.g. "bg-white")
 *   tone             "light" (default) or "dark" for dark sidebars
 */
export default function SearchSelect({
  items = [],
  value = "",
  onChange,
  placeholder = "Search…",
  allOption = null,
  extraOptions = [],
  required = false,
  requiredMessage = "Please choose an option from the list.",
  disabled = false,
  disabledPlaceholder,
  name,
  id,
  ariaLabel,
  onSearch,
  searchDelay = 300,
  selectedLabel,
  className = "",
  tone = "light",
}) {
  const valueStr = value == null ? "" : String(value);
  const reactId = useId();
  const inputId = id || `search-select-${reactId}`;
  const errorId = `${inputId}-error`;

  const wrapperRef = useRef(null);
  const inputRef = useRef(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // ---- Option normalisation -------------------------------------------
  const baseItems = useMemo(
    () =>
      (items || []).map((it) => ({
        id: String(it.id),
        label: String(it.label ?? ""),
        sublabel: it.sublabel ? String(it.sublabel) : "",
        kind: "item",
      })),
    [items],
  );

  const specialOptions = useMemo(() => {
    const list = [];
    if (allOption) {
      list.push({
        id: String(allOption.value ?? ""),
        label: String(allOption.label ?? ""),
        sublabel: "",
        kind: "all",
      });
    }
    for (const o of extraOptions || []) {
      list.push({
        id: String(o.value),
        label: String(o.label ?? ""),
        sublabel: o.sublabel ? String(o.sublabel) : "",
        kind: "extra",
      });
    }
    return list;
  }, [allOption, extraOptions]);

  // Remember every option seen (items + search results) so the chosen label
  // survives when server-search results no longer contain it.
  const seenRef = useRef(new Map());
  for (const o of baseItems) seenRef.current.set(o.id, o);

  // ---- Server search ----------------------------------------------------
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);

  useEffect(() => {
    if (!onSearch) return undefined;
    const q = query.trim();
    if (!q) {
      searchSeq.current += 1;
      setSearchResults(null);
      setSearching(false);
      return undefined;
    }
    setSearching(true);
    const seq = ++searchSeq.current;
    const t = setTimeout(async () => {
      try {
        const res = await onSearch(q);
        if (seq !== searchSeq.current) return;
        setSearchResults(
          (res || []).map((it) => ({
            id: String(it.id),
            label: String(it.label ?? ""),
            sublabel: it.sublabel ? String(it.sublabel) : "",
            kind: "item",
          })),
        );
      } catch (e) {
        if (seq !== searchSeq.current) return;
        console.error("SearchSelect search failed", e);
        setSearchResults([]);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, searchDelay);
    return () => clearTimeout(t);
  }, [query, onSearch, searchDelay]);

  if (searchResults) {
    for (const o of searchResults) seenRef.current.set(o.id, o);
  }

  // ---- Selected option ------------------------------------------------
  const found =
    specialOptions.find((o) => o.id === valueStr) ||
    baseItems.find((o) => o.id === valueStr) ||
    seenRef.current.get(valueStr) ||
    null;
  const foundLabel = found
    ? found.label
    : valueStr && selectedLabel
      ? String(selectedLabel)
      : null;
  const foundKind = found ? found.kind : "item";

  const selectedOption = useMemo(() => {
    if (foundLabel == null) return null;
    return { id: valueStr, label: foundLabel, sublabel: "", kind: foundKind };
  }, [valueStr, foundLabel, foundKind]);

  // "All …" shows as the placeholder (empty box) so typing starts clean.
  const displayLabel = useCallback(
    (item) => (!item || item.kind === "all" ? "" : item.label),
    [],
  );

  // ---- Visible options ----------------------------------------------------
  const visibleOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (o) =>
      !q ||
      o.label.toLowerCase().includes(q) ||
      o.sublabel.toLowerCase().includes(q);
    const specials = specialOptions.filter(matches);
    if (onSearch && q) {
      return [...specials, ...(searchResults || []).filter(matches)];
    }
    return [...specials, ...baseItems.filter(matches)];
  }, [query, specialOptions, baseItems, onSearch, searchResults]);

  // ---- Required validation ---------------------------------------------
  const [showRequiredError, setShowRequiredError] = useState(false);
  useEffect(() => {
    if (valueStr) setShowRequiredError(false);
  }, [valueStr]);

  // ---- Downshift -------------------------------------------------------
  const [inputValue, setInputValue] = useState(() =>
    displayLabel(selectedOption),
  );

  const stateReducer = useCallback(
    (state, { type, changes }) => {
      const T = useCombobox.stateChangeTypes;
      switch (type) {
        // Leaving or escaping never selects; restore the current label.
        case T.InputBlur:
        case T.InputKeyDownEscape:
          return {
            ...changes,
            isOpen: false,
            highlightedIndex: -1,
            selectedItem: state.selectedItem,
            inputValue: displayLabel(state.selectedItem),
          };
        // Closing by clicking the box or the chevron also restores.
        case T.InputClick:
        case T.ToggleButtonClick:
          if (!changes.isOpen) {
            return {
              ...changes,
              inputValue: displayLabel(state.selectedItem),
            };
          }
          return changes;
        default:
          return changes;
      }
    },
    [displayLabel],
  );

  const {
    isOpen,
    highlightedIndex,
    getInputProps,
    getMenuProps,
    getItemProps,
    getToggleButtonProps,
  } = useCombobox({
    id: `search-select-ds-${reactId}`,
    inputId,
    items: visibleOptions,
    selectedItem: selectedOption,
    inputValue,
    itemToString: displayLabel,
    itemToKey: (item) => (item ? item.id : null),
    stateReducer,
    onInputValueChange: ({ inputValue: next, type }) => {
      setInputValue(next ?? "");
      if (type === useCombobox.stateChangeTypes.InputChange) {
        setQuery(next ?? "");
      } else {
        setQuery("");
      }
    },
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem && selectedItem.id !== valueStr) {
        onChange?.(selectedItem.id);
      }
    },
    onIsOpenChange: ({ isOpen: open }) => {
      if (!open) setQuery("");
    },
  });

  // Keep the box in step when the value (or its label) changes from outside.
  useEffect(() => {
    if (!isOpen) setInputValue(displayLabel(selectedOption));
  }, [selectedOption, isOpen, displayLabel]);

  // ---- Portal positioning ------------------------------------------------
  const [menuPos, setMenuPos] = useState(null);
  const MENU_MAX_HEIGHT = 256;

  const updatePosition = useCallback(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vh = window.visualViewport?.height || window.innerHeight;
    const spaceBelow = vh - r.bottom;
    const spaceAbove = r.top;
    const openUp =
      spaceBelow < Math.min(MENU_MAX_HEIGHT, 160) && spaceAbove > spaceBelow;
    setMenuPos({
      left: r.left,
      width: r.width,
      top: openUp ? undefined : r.bottom + 4,
      bottom: openUp ? window.innerHeight - r.top + 4 : undefined,
      maxHeight: Math.max(
        120,
        Math.min(MENU_MAX_HEIGHT, (openUp ? spaceAbove : spaceBelow) - 12),
      ),
    });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    updatePosition();
    const onMove = () => updatePosition();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    window.visualViewport?.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      window.visualViewport?.removeEventListener("resize", onMove);
    };
  }, [isOpen, updatePosition]);

  // ---- Render -------------------------------------------------------------
  const isEmptyValue = !valueStr || selectedOption?.kind === "all";
  const showClear = !disabled && !required && !isEmptyValue;
  const clearTo = allOption ? String(allOption.value ?? "") : "";

  const shownPlaceholder = disabled
    ? disabledPlaceholder || placeholder
    : selectedOption?.kind === "all"
      ? selectedOption.label
      : placeholder;

  const menuProps = getMenuProps({}, { suppressRefError: true });
  const trimmedQuery = query.trim();

  const menu = (
    <ul
      {...menuProps}
      style={{
        position: "fixed",
        zIndex: 9999,
        left: menuPos?.left ?? 0,
        width: menuPos?.width ?? 0,
        top: menuPos?.top,
        bottom: menuPos?.bottom,
        maxHeight: menuPos?.maxHeight ?? MENU_MAX_HEIGHT,
        display: isOpen && menuPos ? "block" : "none",
      }}
      className="overflow-y-auto overscroll-contain bg-white border border-gray-200 rounded-lg shadow-lg py-1 text-sm"
    >
      {isOpen &&
        visibleOptions.map((item, index) => {
          const isSelected = item.id === valueStr && !!selectedOption;
          const isHighlighted = highlightedIndex === index;
          return (
            <li
              key={`${item.kind}:${item.id}`}
              {...getItemProps({ item, index })}
              className={`px-3 py-2 cursor-pointer select-none ${
                isHighlighted ? "bg-sky-50" : ""
              } ${isSelected ? "font-semibold" : ""}`}
            >
              <div
                className={`truncate ${
                  item.kind === "item" ? "text-slate-800" : "text-slate-600"
                }`}
              >
                {item.label}
              </div>
              {item.sublabel ? (
                <div className="text-xs text-slate-500 truncate font-normal">
                  {item.sublabel}
                </div>
              ) : null}
            </li>
          );
        })}
      {isOpen && onSearch && trimmedQuery && searching ? (
        <li className="px-3 py-2 text-slate-500" aria-live="polite">
          Searching…
        </li>
      ) : null}
      {isOpen &&
      visibleOptions.length === 0 &&
      !(onSearch && trimmedQuery && searching) ? (
        <li className="px-3 py-2 text-slate-500" aria-live="polite">
          No matches
        </li>
      ) : null}
    </ul>
  );

  return (
    <div className="relative" ref={wrapperRef}>
      <input
        {...getInputProps({
          ref: inputRef,
          disabled,
          placeholder: shownPlaceholder,
          "aria-label": ariaLabel,
          "aria-invalid": showRequiredError || undefined,
          "aria-describedby": showRequiredError ? errorId : undefined,
          "aria-required": required || undefined,
          onFocus: (e) => e.target.select(),
        })}
        className={`w-full pl-3 ${showClear ? "pr-14" : "pr-9"} py-2 rounded-lg border ${
          showRequiredError
            ? "border-rose-400"
            : tone === "dark"
              ? "border-white/10"
              : "border-gray-200"
        } ${
          tone === "dark"
            ? "bg-white/5 text-slate-200 placeholder:text-slate-400"
            : /(^|\s)bg-/.test(className)
              ? ""
              : "bg-gray-50"
        } outline-none focus:ring-2 focus:ring-sky-500 text-sm disabled:bg-gray-100 disabled:text-slate-500 disabled:cursor-not-allowed ${className}`}
      />

      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
        {showClear ? (
          <button
            type="button"
            onClick={() => {
              onChange?.(clearTo);
              setQuery("");
              inputRef.current?.focus();
            }}
            className="p-1 rounded text-slate-400 hover:text-slate-600"
            aria-label="Clear selection"
            tabIndex={-1}
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
        <button
          type="button"
          {...getToggleButtonProps({ disabled })}
          className="p-1 rounded text-slate-400 hover:text-slate-600 disabled:cursor-not-allowed"
          aria-label="Show options"
          tabIndex={-1}
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      {/* Carries the chosen id for form submit, and lets the browser block
          submit when `required` (a hidden/readOnly input would skip
          validation, so it is a real, visually hidden input). */}
      {name || required ? (
        <input
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          value={isEmptyValue && required ? "" : valueStr}
          required={required}
          disabled={disabled}
          onChange={() => {}}
          onInvalid={(e) => {
            e.preventDefault();
            setShowRequiredError(true);
            inputRef.current?.focus();
          }}
          className="absolute left-0 bottom-0 w-px h-px opacity-0 pointer-events-none"
        />
      ) : null}

      {showRequiredError ? (
        <p id={errorId} className="mt-1 text-xs text-rose-600">
          {requiredMessage}
        </p>
      ) : null}

      {mounted ? createPortal(menu, document.body) : null}
    </div>
  );
}
