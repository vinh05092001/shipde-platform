'use client';

import React, { Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { GlobalSearchContent, readSearchUrl } from '@/components/GlobalSearchModal';
import type { SearchEntityType, SearchResultItem } from '@shipde/contracts';
import { PageHeader } from '@/components/ui/PageHeader';
import { Search } from 'lucide-react';
import { PermissionGate } from '@/components/shell/PermissionGate';

export interface SearchPageProps {
  initialQuery?: string;
  initialType?: SearchEntityType;
  initialLoading?: boolean;
  initialError?: string | null;
  initialForbidden?: boolean;
  initialItems?: SearchResultItem[];
  initialTotal?: number;
  initialValidationMessage?: string | null;
  initialIsPartial?: boolean;
  initialHasSearched?: boolean;
  onNavigate?: (url: string) => void;
}

export const SearchPageContent: React.FC<SearchPageProps> = ({
  initialQuery = '',
  initialType = 'ALL',
  initialLoading,
  initialError,
  initialForbidden,
  initialItems,
  initialTotal,
  initialValidationMessage,
  initialIsPartial,
  initialHasSearched,
  onNavigate,
}) => {
  return (
    <main className="console-page console-stack md:px-6!">
      <PageHeader
        icon={Search}
        title="Tìm kiếm"
        description="Tra cứu đơn hàng, vận đơn, khiếu nại và đối soát của cửa hàng."
      />
      <GlobalSearchContent
        standalone={true}
        initialQuery={initialQuery}
        initialType={initialType}
        initialLoading={initialLoading}
        initialError={initialError}
        initialForbidden={initialForbidden}
        initialItems={initialItems}
        initialTotal={initialTotal}
        initialValidationMessage={initialValidationMessage}
        initialIsPartial={initialIsPartial}
        initialHasSearched={initialHasSearched}
        onSelectResult={(item) => {
          if (item.url) {
            onNavigate?.(item.url);
          }
        }}
      />
    </main>
  );
};

export const SearchPageInner: React.FC<SearchPageProps> = (props) => {
  const searchParams = useSearchParams();
  const router = useRouter();

  const { query: queryFromUrl, type: typeFromUrl } = readSearchUrl(searchParams?.toString() ?? '');

  return (
    <SearchPageContent
      {...props}
      initialQuery={props.initialQuery !== undefined ? props.initialQuery : queryFromUrl}
      initialType={props.initialType !== undefined ? props.initialType : typeFromUrl}
      onNavigate={props.onNavigate || ((url: string) => router.push(url))}
    />
  );
};

export const SearchPage: React.FC<SearchPageProps> = (props = {}) => {
  return (
    <PermissionGate title="Tìm kiếm">
      <Suspense
        fallback={
          <div className="console-page flex items-center gap-2 text-(--text-secondary)">
            <div className="flex items-center gap-2">
              <Search className="size-4 text-(--primary) animate-pulse" aria-hidden="true" />
              <span>Đang chuẩn bị trang tìm kiếm...</span>
            </div>
          </div>
        }
      >
        <SearchPageInner {...props} />
      </Suspense>
    </PermissionGate>
  );
};

export default SearchPage;
