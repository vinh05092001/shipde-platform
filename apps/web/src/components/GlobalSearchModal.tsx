'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Package,
  Truck,
  FileSpreadsheet,
  TriangleAlert,
  DollarSign,
  X,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { SearchEntityType, SearchResultItem, SearchResponse } from '@shipde/contracts';
import { SearchResultOption } from './SearchResultOption';
import { EmptyState } from './ui/EmptyState';
import { SectionCard } from './ui/SectionCard';

export interface GlobalSearchProps {
  isOpen?: boolean;
  onClose?: () => void;
  onSelectResult?: (item: SearchResultItem) => void;
  initialQuery?: string;
  initialType?: SearchEntityType;
  initialLoading?: boolean;
  initialItems?: SearchResultItem[];
  initialTotal?: number;
  initialError?: string | null;
  initialForbidden?: boolean;
  initialForbiddenMessage?: string | null;
  initialValidationMessage?: string | null;
  initialHasSearched?: boolean;
  initialIsPartial?: boolean;
  initialCanAccessRecon?: boolean;
  apiBase?: string;
  standalone?: boolean;
}

const FILTER_TABS: Array<{
  id: SearchEntityType;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'ALL', label: 'Tất cả', icon: Search },
  { id: 'ORDER', label: 'Đơn hàng', icon: Package },
  { id: 'WAYBILL', label: 'Vận đơn', icon: Truck },
  { id: 'BATCH', label: 'Bảng kê', icon: FileSpreadsheet },
  { id: 'CASE', label: 'Khiếu nại và ngoại lệ', icon: TriangleAlert },
  { id: 'TRANSACTION', label: 'Lệch cước', icon: DollarSign },
];

const SEARCH_TYPES = new Set<string>(FILTER_TABS.map((tab) => tab.id));

/** Reads `?q` and `?type` from a page query string; an unknown type falls back to ALL. */
export function readSearchUrl(search: string): { query: string; type: SearchEntityType } {
  const params = new URLSearchParams(search);
  const rawType = params.get('type')?.trim().toUpperCase() ?? '';
  return {
    query: params.get('q') ?? '',
    type: SEARCH_TYPES.has(rawType) ? (rawType as SearchEntityType) : 'ALL',
  };
}

/**
 * Writes the category into a query string, keeping unrelated parameters. The keyword is never
 * written and any `q` is dropped: searches may be customer phone numbers or emails, which must
 * not end up in the address bar or browser history.
 */
export function searchUrlParams(type: SearchEntityType, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  params.delete('q');
  if (type !== 'ALL') params.set('type', type);
  else params.delete('type');
  return params;
}

export const GlobalSearchContent: React.FC<GlobalSearchProps> = ({
  onClose,
  onSelectResult,
  initialQuery = '',
  initialType = 'ALL',
  initialLoading = false,
  initialItems,
  initialTotal,
  initialError = null,
  initialForbidden = false,
  initialValidationMessage = null,
  initialHasSearched,
  initialIsPartial = false,
  apiBase,
  standalone = false,
}) => {
  const [query, setQuery] = useState<string>(initialQuery);
  const [submitted, setSubmitted] = useState(initialQuery.trim());
  const [activeType, setActiveType] = useState<SearchEntityType>(initialType);
  const [loading, setLoading] = useState<boolean>(initialLoading);
  const [items, setItems] = useState<SearchResultItem[]>(initialItems ?? []);
  const [total, setTotal] = useState<number>(
    initialTotal ?? (initialItems ? initialItems.length : 0)
  );
  const [hasSearched, setHasSearched] = useState<boolean>(
    initialHasSearched ?? (initialItems !== undefined || initialError !== null || initialForbidden)
  );
  const [validationError, setValidationError] = useState<string | null>(initialValidationMessage);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);
  const [isForbidden, setIsForbidden] = useState<boolean>(initialForbidden);
  const [reference, setReference] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [isPartialNotice, setIsPartialNotice] = useState<boolean>(initialIsPartial);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const resolvedApiBase =
    apiBase ||
    (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_API_URL) ||
    'http://localhost:3001';

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Execute search API request
  const executeSearch = useCallback(
    async (searchTerm: string, filterType: SearchEntityType) => {
      const trimmed = searchTerm.trim();
      if (!trimmed) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setItems([]);
        setTotal(0);
        setValidationError(null);
        setErrorMsg(null);
        setIsForbidden(false);
        setHasSearched(false);
        setLoading(false);
        return;
      }

      if (trimmed.length < 2) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setErrorMsg(null);
        setIsForbidden(false);
        setValidationError('Tối thiểu 2 ký tự để tìm kiếm.');
        setItems([]);
        setTotal(0);
        setLoading(false);
        return;
      }

      setValidationError(null);
      setErrorMsg(null);
      setIsForbidden(false);
      setReference(null);
      setLoading(true);

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const token =
          typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;
        const url = new URL(`${resolvedApiBase}/api/v1/search`);
        url.searchParams.set('q', trimmed);
        if (filterType && filterType !== 'ALL') {
          url.searchParams.set('type', filterType);
        }

        const headers: Record<string, string> = {
          Accept: 'application/json',
        };
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }

        const res = await fetch(url.toString(), {
          headers,
          signal: controller.signal,
        });

        if (!res.ok) {
          const envelope = await res.json().catch(() => null);
          if (controller.signal.aborted) return;
          const reference = envelope?.meta?.correlation_id;
          setReference(typeof reference === 'string' ? reference : null);
          setIsForbidden(res.status === 403);
          setErrorMsg(res.status === 403 ? null : 'Không thể tải kết quả tìm kiếm.');
          setItems([]);
          setTotal(0);
          setHasSearched(true);
          return;
        }

        const data: SearchResponse = await res.json();
        if (controller.signal.aborted) return;
        const returnedItems = data.data?.items || [];
        const returnedTotal = data.data?.total || returnedItems.length;

        setItems(returnedItems);
        setTotal(returnedTotal);
        setHasSearched(true);
        setSelectedIndex(0);

        // Check if partial results notice is appropriate
        const isLimited = returnedTotal > returnedItems.length;
        setIsPartialNotice(isLimited);
      } catch {
        if (controller.signal.aborted) return;
        setErrorMsg(
          'Lỗi kết nối mạng khi tìm kiếm. Vui lòng kiểm tra lại đường truyền và thử lại.'
        );
        setItems([]);
        setTotal(0);
        setHasSearched(true);
      } finally {
        if (abortControllerRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [resolvedApiBase]
  );

  const searchTerm = standalone ? submitted : query;
  const previousType = useRef(activeType);
  useEffect(() => {
    if (initialItems !== undefined || initialError !== null || initialForbidden) return;
    const delay = standalone || previousType.current !== activeType ? 0 : 250;
    previousType.current = activeType;
    const timer = setTimeout(() => void executeSearch(searchTerm, activeType), delay);
    return () => clearTimeout(timer);
  }, [
    standalone,
    searchTerm,
    activeType,
    executeSearch,
    initialItems,
    initialError,
    initialForbidden,
  ]);

  // Standalone /search page only: the category lives in the page URL, so reload, Back and Forward
  // restore it; the keyword stays out of the address and history. On open the current entry is
  // rewritten in place: a legacy `/search?q=…` link still runs its search (the initial query) but
  // `q` is scrubbed with replaceState before any category change can push a new entry, and an
  // unknown `type` is normalised without adding an entry. The header modal never touches the address.
  const urlSynced = useRef(false);
  useEffect(() => {
    if (!standalone) return;
    const url = new URL(window.location.href);
    url.search = searchUrlParams(activeType, url.search).toString();
    if (url.href === window.location.href) {
      urlSynced.current = true;
      return;
    }
    if (urlSynced.current) window.history.pushState(null, '', url);
    else window.history.replaceState(window.history.state, '', url);
    urlSynced.current = true;
  }, [standalone, activeType]);

  useEffect(() => {
    if (!standalone) return;
    const restore = () => setActiveType(readSearchUrl(window.location.search).type);
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [standalone]);

  // Handle item click / enter activation
  const handleSelectItem = (item: SearchResultItem) => {
    if (onSelectResult) {
      onSelectResult(item);
    } else if (item.url && typeof window !== 'undefined') {
      window.location.assign(item.url);
    }
  };

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && onClose) {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.target !== inputRef.current || e.nativeEvent.isComposing) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (items.length > 0 ? (prev + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (showResults && query.trim() === term && items[selectedIndex]) {
        handleSelectItem(items[selectedIndex]);
      } else {
        submit();
      }
    }
  };

  // Scroll active item into view
  useEffect(() => {
    if (listRef.current && selectedIndex >= 0) {
      const activeEl = listRef.current.children[selectedIndex] as HTMLElement;
      if (activeEl?.scrollIntoView) {
        activeEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex]);

  const handleResetToAll = () => {
    if (activeType === 'ALL') void executeSearch(term, 'ALL');
    else setActiveType('ALL');
  };

  // Clear both the keyword and the type filter (standalone page "Xóa bộ lọc")
  const handleClearFilters = () => {
    setActiveType('ALL');
    handleClearQuery();
  };

  // Handle clear query
  const handleClearQuery = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setQuery('');
    setSubmitted('');
    setValidationError(null);
    setErrorMsg(null);
    setIsForbidden(false);
    setItems([]);
    setTotal(0);
    setHasSearched(false);
    setLoading(false);
    inputRef.current?.focus();
  };

  const term = standalone ? submitted : query.trim();
  const category = FILTER_TABS.find((tab) => tab.id === activeType);
  const showResults = !loading && !isForbidden && !errorMsg && !validationError && items.length > 0;
  const showWelcome = !loading && !hasSearched && !validationError;
  const optionId = (item: SearchResultItem) =>
    `${standalone ? 'search' : 'modal-search'}-item-${item.id}`;
  const listId = standalone ? 'search-results-list' : 'modal-search-results-list';
  const submit = () => {
    const next = query.trim();
    if (standalone && next !== submitted) setSubmitted(next);
    else void executeSearch(next, activeType);
  };
  return (
    <div
      data-testid="search-dialog"
      role={standalone ? 'region' : 'dialog'}
      aria-modal={!standalone || undefined}
      aria-label="Tìm kiếm toàn hệ thống"
      onKeyDown={handleKeyDown}
      className={
        standalone
          ? 'space-y-4'
          : 'max-h-dvh overflow-y-auto rounded-xl bg-(--bg-card) p-4 shadow-xl'
      }
    >
      <section
        aria-label="Bộ lọc tìm kiếm"
        className={standalone ? 'section-card space-y-3 p-4' : 'space-y-3'}
      >
        <div
          role="group"
          aria-label="Loại hồ sơ"
          className="flex flex-wrap gap-1 border-b border-(--border-subtle) pb-2"
        >
          {FILTER_TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              data-testid={`type-filter-${id}`}
              aria-pressed={activeType === id}
              onClick={() => setActiveType(id)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm font-medium ${activeType === id ? 'bg-(--surface-brand) text-(--surface-brand-text)' : 'text-(--text-secondary) hover:bg-(--bg-subtle)'}`}
            >
              <Icon aria-hidden="true" className="size-4" />
              {label}
            </button>
          ))}
        </div>
        <form
          role="search"
          aria-label="Tra cứu trong cửa hàng"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="flex items-center gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              size={18}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-muted)"
            />
            <input
              ref={inputRef}
              data-testid="search-input"
              type="text"
              role="searchbox"
              aria-label="Từ khóa tìm kiếm toàn hệ thống"
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? `${listId}-validation` : undefined}
              aria-autocomplete="list"
              aria-controls={showResults ? listId : undefined}
              aria-activedescendant={
                showResults && items[selectedIndex] ? optionId(items[selectedIndex]) : undefined
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
              maxLength={100}
              placeholder={
                activeType === 'CASE' ? 'Mã khiếu nại, mã vận đơn…' : 'Nhập mã hoặc từ khóa…'
              }
              className="modern-input min-h-11 w-full pl-10 pr-10"
            />
            {query && (
              <button
                type="button"
                data-testid="search-clear-button"
                aria-label="Xóa từ khóa tìm kiếm"
                title="Xóa từ khóa tìm kiếm"
                onClick={handleClearQuery}
                className="absolute right-1 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center text-(--text-muted)"
              >
                <X size={16} />
              </button>
            )}
          </div>
          {standalone ? (
            <button
              type="submit"
              disabled={!query.trim() || loading}
              className="btn-primary shrink-0 transition-none!"
            >
              Tìm kiếm
            </button>
          ) : (
            <button
              type="button"
              data-testid="search-close-button"
              onClick={onClose}
              className="btn-secondary"
              aria-label="Đóng hộp thoại tìm kiếm"
            >
              Esc
            </button>
          )}
        </form>
        {validationError && (
          <div
            role="alert"
            id={`${listId}-validation`}
            data-testid="search-validation-error"
            className="flex items-center gap-2 text-sm text-(--status-warn-text)"
          >
            <TriangleAlert size={16} />
            {validationError}
          </div>
        )}
        {standalone && (term || activeType !== 'ALL') && (
          <div className="filter-bar-chips">
            {activeType !== 'ALL' && (
              <span className="filter-chip">
                {category?.label}
                <button
                  type="button"
                  aria-label="Bỏ lọc loại hồ sơ"
                  onClick={() => setActiveType('ALL')}
                >
                  <X size={14} />
                </button>
              </span>
            )}
            {term && (
              <span className="filter-chip min-w-0 max-w-full">
                <span className="truncate" title={term}>
                  {term}
                </span>
                <button type="button" aria-label="Bỏ lọc từ khóa" onClick={handleClearQuery}>
                  <X size={14} />
                </button>
              </span>
            )}
            <button
              type="button"
              data-testid="search-clear-filters"
              className="btn-secondary"
              onClick={handleClearFilters}
            >
              Xóa lọc
            </button>
          </div>
        )}
      </section>
      <SectionCard
        title="Kết quả tìm kiếm"
        flush
        description={
          showResults
            ? `Tìm thấy ${total} kết quả cho “${term}”.`
            : 'Chỉ hiển thị hồ sơ bạn được phép xem.'
        }
        className={standalone ? 'break-words' : 'mt-3 break-words'}
      >
        <div
          role="region"
          aria-label="Danh sách hồ sơ"
          aria-busy={loading}
          className={standalone ? 'min-w-0' : 'max-h-96 overflow-y-auto'}
          tabIndex={standalone ? undefined : 0}
        >
          {loading && (
            <div data-testid="search-loading-state" className="space-y-3 p-4">
              <div className="flex items-center gap-2 text-sm">
                <RefreshCw className="size-4 animate-spin" />
                Đang tìm kiếm dữ liệu trên toàn hệ thống...
              </div>
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  data-testid="search-loading-skeleton"
                  className="h-8 animate-pulse rounded bg-(--bg-subtle)"
                />
              ))}
            </div>
          )}
          {!loading && (errorMsg || isForbidden) && (
            <div
              role="alert"
              data-testid={isForbidden ? 'search-forbidden-state' : 'search-error-state'}
            >
              <EmptyState
                variant="plain"
                icon={isForbidden ? ShieldAlert : TriangleAlert}
                title={isForbidden ? 'Bạn chưa có quyền tra cứu' : 'Chưa tải được kết quả'}
                description={
                  isForbidden
                    ? 'Chọn tất cả danh mục để tìm trong những hồ sơ bạn được phép xem.'
                    : 'Kiểm tra kết nối rồi thử tìm lại.'
                }
                action={
                  isForbidden ? (
                    <button
                      type="button"
                      data-testid="forbidden-reset-filter-button"
                      className="btn-secondary"
                      onClick={handleResetToAll}
                    >
                      Quay lại tất cả danh mục
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="search-retry-button"
                      className="btn-secondary"
                      onClick={() => executeSearch(term, activeType)}
                    >
                      <RefreshCw size={16} />
                      Thử lại
                    </button>
                  )
                }
              >
                {(reference ||
                  (isForbidden && (activeType === 'BATCH' || activeType === 'TRANSACTION'))) && (
                  <details className="text-sm text-(--text-muted)">
                    <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                    {reference && <p className="break-all font-mono">{reference}</p>}
                    {isForbidden && (activeType === 'BATCH' || activeType === 'TRANSACTION') && (
                      <p>
                        Quyền đối soát:{' '}
                        <span className="break-all font-mono">
                          reconciliation:view_contract_rates
                        </span>{' '}
                        hoặc{' '}
                        <span className="break-all font-mono">reconciliation:run_review_audit</span>
                      </p>
                    )}
                  </details>
                )}
              </EmptyState>
            </div>
          )}
          {showWelcome && (
            <EmptyState
              variant="plain"
              testId="search-empty-state"
              icon={Search}
              title={
                activeType === 'CASE' ? 'Tra cứu hồ sơ khiếu nại và ngoại lệ' : 'Bắt đầu tra cứu'
              }
              description={
                activeType === 'CASE'
                  ? 'Nhập ít nhất 2 ký tự trong mã khiếu nại của hãng hoặc mã vận đơn.'
                  : 'Nhập ít nhất 2 ký tự hoặc chọn một gợi ý bên dưới.'
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {(activeType === 'CASE'
                    ? ['GHN', 'GHTK', 'Ngoại lệ']
                    : ['ORD-', 'GHN', 'GHTK', 'Bảng kê', 'Ngoại lệ']
                  ).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setQuery(chip);
                        setSubmitted(chip);
                        inputRef.current?.focus();
                      }}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              }
            >
              <p className="hidden text-sm text-(--text-muted) md:block">
                ↑ ↓ chọn kết quả · Enter mở hồ sơ{!standalone && ' · Esc đóng'}
              </p>
            </EmptyState>
          )}
          {!loading &&
            !errorMsg &&
            !isForbidden &&
            hasSearched &&
            !validationError &&
            items.length === 0 && (
              <EmptyState
                variant="plain"
                testId="search-no-results-state"
                icon={Search}
                title="Không tìm thấy kết quả phù hợp"
                description={`Kiểm tra lại chính tả của “${term}” hoặc thử danh mục khác.`}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {activeType !== 'ALL' && (
                      <button type="button" className="btn-secondary" onClick={handleResetToAll}>
                        Tìm trong tất cả danh mục
                      </button>
                    )}
                    <button type="button" className="btn-secondary" onClick={handleClearQuery}>
                      Xóa từ khóa
                    </button>
                  </div>
                }
              />
            )}
          {showResults && (
            <div data-testid="search-success-state">
              {isPartialNotice && (
                <p data-testid="search-partial-state" className="px-4 py-2 text-sm text-teal-800">
                  Hiển thị {items.length}/{total} kết quả
                </p>
              )}
              <div
                ref={listRef}
                role="listbox"
                aria-label="Danh sách kết quả tìm kiếm"
                data-testid="search-results-list"
                id={listId}
                className="divide-y divide-(--border-subtle)"
              >
                {items.map((item, index) => (
                  <SearchResultOption
                    key={item.id}
                    id={optionId(item)}
                    item={item}
                    selected={selectedIndex === index}
                    onHighlight={() => setSelectedIndex(index)}
                    onOpen={() => handleSelectItem(item)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
};

export const GlobalSearchModal: React.FC<GlobalSearchProps> = (props) => {
  const { isOpen = false, onClose } = props;

  // Close on Escape or click outside
  useEffect(() => {
    if (!isOpen) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-2xl">
        <GlobalSearchContent {...props} standalone={false} />
      </div>
    </div>
  );
};
