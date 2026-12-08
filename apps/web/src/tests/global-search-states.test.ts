import * as assert from 'node:assert';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { GlobalSearchModal, GlobalSearchContent } from '@/components/GlobalSearchModal';
import SearchPage, { SearchPageContent } from '@/app/search/page';
import { ShipmentListTab } from '@/components/ShipmentListTab';
import { MASTER_SHIPMENTS } from '@/services/unifiedDataStore';
import { consoleResultDestination } from '@/components/shell/legacy-destination';
import { SAMPLE_ITEMS as mockItems } from './search-results-fixture';

/**
 * FEAT-COM-01: Global Search UI States & Keyboard Accessibility Test Suite
 * Proves every AGENTS.md required state:
 * 1. Loading state (skeletons, aria-busy, spinner)
 * 2. Empty initial state (search prompt, quick tips, suggestions)
 * 3. No-results state (query entered, 0 items returned, recovery actions)
 * 4. Validation error state (< 2 chars, aria-invalid, alert feedback)
 * 5. Error state (server/network failure, retry recovery button)
 * 6. Forbidden state (403 on restricted categories without RBAC capabilities, reset recovery button)
 * 7. Partial state (limited results banner, category scope notes)
 * 8. Success state (rich result cards, entity icons, status badges, PII masked subtitles)
 * 9. Recovery state (actionable buttons to recover from any error/forbidden/empty state)
 * 10. Keyboard & A11y accessibility (dialog, searchbox, listbox, options, aria-selected, shortcuts)
 * 11. Standalone `/search` screen integration
 */
async function runGlobalSearchTestSuite() {
  console.log('================================================================');
  console.log('SHIP DỄ — GLOBAL SEARCH UI STATES TEST SUITE (FEAT-COM-01)');
  console.log('================================================================');

  // 1. UI State: LOADING
  console.log('🧪 1. Testing LOADING State...');
  const loadingHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialLoading: true,
      initialQuery: 'ORD',
    })
  );
  assert.ok(
    loadingHtml.includes('data-testid="search-loading-state"'),
    'Loading state must render search-loading-state container'
  );
  assert.ok(
    loadingHtml.includes('data-testid="search-loading-skeleton"'),
    'Loading state must render loading skeletons with animation'
  );
  assert.ok(
    loadingHtml.includes('animate-pulse'),
    'Loading skeletons must have animate-pulse styling'
  );
  assert.ok(
    loadingHtml.includes('aria-busy="true"'),
    'Results container must have aria-busy="true" during load'
  );
  assert.ok(
    loadingHtml.includes('Đang tìm kiếm dữ liệu trên toàn hệ thống...'),
    'Loading state must inform user that global search is in-flight'
  );
  console.log('   ✅ Loading state verified');

  // 2. UI State: EMPTY INITIAL STATE
  console.log('🧪 2. Testing EMPTY Initial State...');
  const emptyHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: '',
      initialHasSearched: false,
    })
  );
  assert.ok(
    emptyHtml.includes('data-testid="search-empty-state"'),
    'Empty initial state must render search-empty-state'
  );
  assert.ok(
    emptyHtml.includes('Tra Cứu Nhanh Toàn Hệ Thống'),
    'Empty state must render welcome title'
  );
  assert.ok(
    emptyHtml.includes('Nhập ít nhất 2 ký tự'),
    'Empty state must explain minimum 2 characters requirement'
  );
  assert.ok(
    emptyHtml.includes('ORD-') && emptyHtml.includes('GHN') && emptyHtml.includes('GHTK'),
    'Empty state must render quick query sample chips'
  );
  assert.ok(
    emptyHtml.includes('Enter') && emptyHtml.includes('Esc'),
    'Empty state must render keyboard shortcut guide'
  );
  console.log('   ✅ Empty initial state verified');

  // 3. UI State: NO RESULTS STATE
  console.log('🧪 3. Testing NO-RESULTS State...');
  const noResultsHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'NONEXISTENT_CODE_123',
      initialHasSearched: true,
      initialItems: [],
      initialTotal: 0,
    })
  );
  assert.ok(
    noResultsHtml.includes('data-testid="search-no-results-state"'),
    'No-results state must render search-no-results-state container'
  );
  assert.ok(
    noResultsHtml.includes('Không tìm thấy kết quả phù hợp cho &quot;NONEXISTENT_CODE_123&quot;') ||
      noResultsHtml.includes('Không tìm thấy kết quả phù hợp'),
    'No-results state must display informative message with queried term'
  );
  assert.ok(
    noResultsHtml.includes('Kiểm tra lại chính tả'),
    'No-results state must provide actionable guidance'
  );
  assert.ok(
    noResultsHtml.includes('Xóa từ khóa'),
    'No-results state must provide recovery button to clear search'
  );
  console.log('   ✅ No-results state verified');

  // 4. UI State: VALIDATION ERROR STATE
  console.log('🧪 4. Testing VALIDATION Error State...');
  const validationHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'a',
      initialValidationMessage: 'Vui lòng nhập ít nhất 2 ký tự để bắt đầu tìm kiếm',
    })
  );
  assert.ok(
    validationHtml.includes('data-testid="search-validation-error"'),
    'Validation error state must render search-validation-error element'
  );
  assert.ok(
    validationHtml.includes('role="alert"'),
    'Validation error must have accessible role="alert"'
  );
  assert.ok(
    validationHtml.includes('aria-invalid="true"'),
    'Input must mark aria-invalid="true" on validation error'
  );
  assert.ok(
    validationHtml.includes('Tối thiểu 2 ký tự'),
    'Validation error must show minimum character badge'
  );
  console.log('   ✅ Validation error state verified');

  // 5. UI State: SERVER / NETWORK ERROR STATE
  console.log('🧪 5. Testing SERVER ERROR State...');
  const errorHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'ORD',
      initialError: 'Không thể tải kết quả tìm kiếm từ máy chủ. Vui lòng thử lại.',
    })
  );
  assert.ok(
    errorHtml.includes('data-testid="search-error-state"'),
    'Error state must render search-error-state'
  );
  assert.ok(errorHtml.includes('Lỗi Truy Vấn Dữ Liệu'), 'Error state must render error headline');
  assert.ok(
    errorHtml.includes('Không thể tải kết quả tìm kiếm từ máy chủ'),
    'Error state must render actionable Vietnamese error text'
  );
  assert.ok(
    errorHtml.includes('data-testid="search-retry-button"'),
    'Error state must provide retry recovery button'
  );
  console.log('   ✅ Server error state verified');

  // 6. UI State: FORBIDDEN STATE (403)
  console.log('🧪 6. Testing FORBIDDEN (403) State...');
  const forbiddenHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'statement',
      initialType: 'BATCH',
      initialForbidden: true,
      initialForbiddenMessage:
        'Bạn không có quyền truy cập dữ liệu đối soát bảng kê hoặc lệch cước tài chính (yêu cầu quyền reconciliation:view_contract_rates hoặc reconciliation:run_review_audit).',
    })
  );
  assert.ok(
    forbiddenHtml.includes('data-testid="search-forbidden-state"'),
    'Forbidden state must render search-forbidden-state container'
  );
  assert.ok(
    forbiddenHtml.includes('Quyền Truy Cập Bị Từ Chối (403)'),
    'Forbidden state must display 403 authorization header'
  );
  assert.ok(
    forbiddenHtml.includes('reconciliation:view_contract_rates'),
    'Forbidden message must explain missing required capability'
  );
  assert.ok(
    forbiddenHtml.includes('data-testid="forbidden-reset-filter-button"'),
    'Forbidden state must provide recovery button to switch back to ALL'
  );
  assert.ok(
    forbiddenHtml.includes('Quay lại danh mục Tất Cả'),
    'Forbidden recovery button must offer fallback to permitted category'
  );
  console.log('   ✅ Forbidden state verified');

  // 7. UI State: PARTIAL STATE
  console.log('🧪 7. Testing PARTIAL State...');
  const partialHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'ORD',
      initialItems: mockItems.slice(0, 2),
      initialTotal: 50,
      initialIsPartial: true,
    })
  );
  assert.ok(
    partialHtml.includes('data-testid="search-partial-state"'),
    'Partial state must render search-partial-state indicator'
  );
  assert.ok(
    partialHtml.includes('Hiển thị 2/50 kết quả'),
    'Partial indicator must show bounded count vs total available'
  );
  console.log('   ✅ Partial state verified');

  // 8. UI State: SUCCESS STATE (Populated Multi-Entity Results)
  console.log('🧪 8. Testing SUCCESS State & Multi-Entity Rendering...');
  const successHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'ORD',
      initialItems: mockItems,
      initialTotal: mockItems.length,
    })
  );
  assert.ok(
    successHtml.includes('data-testid="search-success-state"'),
    'Success state must render search-success-state container'
  );
  assert.ok(
    successHtml.includes('data-testid="search-results-list"'),
    'Success state must render search-results-list'
  );
  assert.ok(
    successHtml.includes(`data-testid="search-item-${mockItems[0].id}"`),
    'Must render ORDER entity item'
  );
  assert.ok(
    successHtml.includes(`data-testid="search-item-${mockItems[1].id}"`),
    'Must render WAYBILL entity item'
  );
  assert.ok(
    successHtml.includes(`data-testid="search-item-${mockItems[2].id}"`),
    'Must render BATCH entity item'
  );
  assert.ok(
    successHtml.includes(`data-testid="search-item-${mockItems[3].id}"`),
    'Must render CASE entity item'
  );
  assert.ok(
    successHtml.includes(`data-testid="search-item-${mockItems[4].id}"`),
    'Must render TRANSACTION entity item'
  );

  // Proving PII masking in subtitles
  assert.ok(
    successHtml.includes('090****567'),
    'Recipient phone must be rendered in masked form for users without pii:unmask'
  );
  assert.ok(
    !successHtml.includes('0901234567'),
    'Plaintext raw phone must NEVER leak into search markup when masked'
  );

  // Proving entity codes and status badges
  assert.ok(successHtml.includes('ORD-2026-001'), 'Must display order code badge');
  assert.ok(successHtml.includes('GHN88291042'), 'Must display waybill tracking code');
  assert.ok(successHtml.includes('Giao Thành Công'), 'Must display translated status label');
  for (const [status, label] of [
    ['UNDER_REVIEW', 'Đang xem xét'],
    ['PENDING_REVIEW', 'Chờ duyệt'],
  ]) {
    const batch = mockItems[2];
    const markup = renderToStaticMarkup(
      React.createElement(GlobalSearchContent, {
        initialItems: [
          {
            ...batch,
            status,
            subtitle: `Kỳ: 2026-10 | Trạng thái: ${status}`,
            metadata: { ...batch.metadata, status },
          },
        ],
      })
    );
    assert.ok(markup.includes(label) && !markup.includes(status), status);
  }
  console.log('   ✅ Success state & PII protection verified');

  // 9. RECOVERY STATE: Proving Recovery Pathways Across All Failure Modes
  console.log('🧪 9. Testing RECOVERY Actions & Controls...');
  assert.ok(
    errorHtml.includes('data-testid="search-retry-button"'),
    'Recovery: Retry action present on network/server error'
  );
  assert.ok(
    forbiddenHtml.includes('data-testid="forbidden-reset-filter-button"'),
    'Recovery: Reset-to-all action present on 403 forbidden'
  );
  assert.ok(
    noResultsHtml.includes('Xóa từ khóa'),
    'Recovery: Clear query action present on zero results'
  );
  const clearableQueryHtml = renderToStaticMarkup(
    React.createElement(GlobalSearchModal, {
      isOpen: true,
      initialQuery: 'query-with-text',
    })
  );
  assert.ok(
    clearableQueryHtml.includes('data-testid="search-clear-button"'),
    'Recovery: Clear input button present when text exists'
  );
  console.log('   ✅ Recovery pathways verified');

  // 10. KEYBOARD & ACCESSIBILITY SPECIFICATIONS
  console.log('🧪 10. Testing KEYBOARD Access & A11y Attributes...');
  assert.ok(successHtml.includes('role="dialog"'), 'Search modal must declare role="dialog"');
  assert.ok(
    successHtml.includes('aria-modal="true"'),
    'Search modal must declare aria-modal="true"'
  );
  assert.ok(
    successHtml.includes('aria-label="Tìm kiếm toàn hệ thống"'),
    'Search modal must have accessible label'
  );
  assert.ok(successHtml.includes('role="searchbox"'), 'Search input must declare role="searchbox"');
  assert.ok(successHtml.includes('role="listbox"'), 'Results list must declare role="listbox"');
  assert.ok(successHtml.includes('role="option"'), 'Result items must declare role="option"');
  assert.ok(
    successHtml.includes('aria-selected="true"'),
    'Keyboard active item must declare aria-selected="true"'
  );
  assert.ok(
    successHtml.includes('data-testid="search-close-button"') && successHtml.includes('Esc'),
    'Close button with Esc keyboard shortcut badge must be present'
  );
  console.log('   ✅ Keyboard accessibility & ARIA attributes verified');

  // 11. STANDALONE SEARCH PAGE (`/search`)
  console.log('🧪 11. Testing STANDALONE Search Page (/search)...');
  const pageHtml = renderToStaticMarkup(
    React.createElement(SearchPageContent, {
      initialQuery: 'ORD-2026',
      initialItems: [mockItems[0]],
      initialTotal: 1,
    })
  );
  assert.ok(
    pageHtml.includes('Tìm Kiếm Toàn Hệ Thống') && !pageHtml.includes('FEAT-COM-01'),
    'Standalone page must render clean user-facing page title without internal work-item ID'
  );
  assert.ok(
    pageHtml.includes('Trở về Bảng Điều Khiển'),
    'Standalone page must render back navigation button'
  );
  assert.ok(
    pageHtml.includes('data-testid="search-dialog"') && pageHtml.includes('role="region"'),
    'Standalone page must host search container as a region landmark'
  );
  assert.ok(
    pageHtml.includes(`data-testid="search-item-${mockItems[0].id}"`),
    'Standalone page must render matched items'
  );
  console.log('   ✅ Standalone search page verified');

  // 12. CATEGORY FILTER TABS
  console.log('🧪 12. Testing Entity Category Filter Tabs...');
  assert.ok(
    successHtml.includes('data-testid="type-filter-ALL"') &&
      successHtml.includes('data-testid="type-filter-ORDER"') &&
      successHtml.includes('data-testid="type-filter-WAYBILL"') &&
      successHtml.includes('data-testid="type-filter-BATCH"') &&
      successHtml.includes('data-testid="type-filter-CASE"') &&
      successHtml.includes('data-testid="type-filter-TRANSACTION"'),
    'All entity category filter tabs (ALL, ORDER, WAYBILL, BATCH, CASE, TRANSACTION) must be present'
  );
  console.log('   ✅ Entity category filter tabs verified');

  // 13. RESULT ACTIVATION & RECORD SELECTION (Finding 2 / Real Outcome)
  console.log('🧪 13. Testing RESULT ACTIVATION & RECORD SELECTION (Finding 2)...');

  // 13a. ORDER activation: selects real order in ShipmentListTab; rejects fabricated records on missing
  const realOrderTabHtml = renderToStaticMarkup(
    React.createElement(ShipmentListTab, {
      onOpenTrackingModal: () => {},
      selectedOrderId: 'shp_001',
      selectedOrderCode: 'ORD_ANAN_1042',
    })
  );
  assert.ok(
    realOrderTabHtml.includes('data-selected="true"'),
    'ShipmentListTab must flag real activated order with data-selected="true"'
  );
  assert.ok(
    realOrderTabHtml.includes('data-testid="selected-order-ORD_ANAN_1042"'),
    'ShipmentListTab must render data-testid for the real selected order'
  );
  assert.ok(
    realOrderTabHtml.includes('Nguyễn Văn Hùng'),
    'ShipmentListTab must render actual recipient name from real record'
  );
  assert.ok(
    !realOrderTabHtml.includes('ord-shim-'),
    'ShipmentListTab must NEVER fabricate dummy order IDs'
  );
  assert.ok(
    !realOrderTabHtml.includes('data-testid="activated-order-not-found"'),
    'ShipmentListTab must not show not-found alert for existing order'
  );
  const historicalSessionOrder = {
    ...MASTER_SHIPMENTS[0],
    id: 'session-shipment-history',
    created_at: '2022-01-01T00:00:00Z',
    order_code: 'ORD_SESSION_HISTORY',
  };
  const historicalOrderHtml = renderToStaticMarkup(
    React.createElement(
      SearchParamsContext.Provider,
      { value: new URLSearchParams('period=today') },
      React.createElement(ShipmentListTab, {
        onOpenTrackingModal: () => {},
        selectedOrderCode: historicalSessionOrder.order_code,
        sessionShipments: [historicalSessionOrder],
      })
    )
  );
  assert.ok(
    historicalOrderHtml.includes('data-testid="selected-order-ORD_SESSION_HISTORY"'),
    'ShipmentListTab must show a selected in-session shipment outside the saved date window'
  );

  // Missing order: must show real not-found state with recovery, never invent DELIVERED record
  const missingOrderTabHtml = renderToStaticMarkup(
    React.createElement(ShipmentListTab, {
      onOpenTrackingModal: () => {},
      selectedOrderId: 'ord-missing-9999',
      selectedOrderCode: 'ORD-NONEXISTENT',
    })
  );
  assert.ok(
    missingOrderTabHtml.includes('data-testid="activated-order-not-found"'),
    'ShipmentListTab must render activated-order-not-found when order does not exist'
  );
  assert.ok(
    missingOrderTabHtml.includes('ORD-NONEXISTENT'),
    'ShipmentListTab not-found banner must display missing order code'
  );
  assert.ok(
    missingOrderTabHtml.includes('Quay lại danh sách'),
    'ShipmentListTab not-found banner must offer recovery action'
  );
  // The legacy list reads only sample and in-session shipments, so a "Thử lại" button would
  // re-run nothing; the banner offers the one action that changes the outcome (FEAT-COM-01).
  assert.ok(
    !missingOrderTabHtml.includes('Thử lại'),
    'ShipmentListTab not-found banner must not offer a retry that fetches nothing'
  );
  assert.ok(
    !missingOrderTabHtml.includes('data-selected="true"'),
    'ShipmentListTab must never fabricate a selected row for missing order'
  );

  // Recovery: an available shipment within the default creation window remains visible.
  const recentShipment = {
    ...MASTER_SHIPMENTS[0],
    created_at: new Date().toISOString(),
    order_code: 'ORD_RECOVERY_CURRENT',
  };
  const recoveredOrderTabHtml = renderToStaticMarkup(
    React.createElement(ShipmentListTab, {
      onOpenTrackingModal: () => {},
      selectedOrderId: null,
      selectedOrderCode: null,
      sessionShipments: [recentShipment],
    })
  );
  assert.ok(
    !recoveredOrderTabHtml.includes('data-testid="activated-order-not-found"'),
    'ShipmentListTab must not show not-found alert after recovery'
  );
  assert.ok(
    recoveredOrderTabHtml.includes('ORD_RECOVERY_CURRENT'),
    'ShipmentListTab must restore authorized shipment list after recovery'
  );
  console.log('   ✅ Order activation & missing-order recovery verified');

  // 13b–13e (event audit 08/12): the sample exceptions, claims and reconciliation tabs were
  // removed; case, claim, batch and transaction results open their live screens (13f).

  // 13f. Console activation (page.tsx onSelectResult → consoleResultDestination): every result
  // opens its live entity screen; a protocol-relative or absolute URL never leaves the app.
  const live = (type: string, url: string, code = 'C-1') =>
    consoleResultDestination({ type, code, url });
  assert.strictEqual(live('WAYBILL', '/shipments/s-1'), '/shipments/s-1/tracking');
  assert.strictEqual(live('ORDER', '/orders/o-1'), '/orders/o-1');
  assert.strictEqual(live('CASE', '/exceptions/c-1'), '/exceptions/c-1/assignment');
  assert.strictEqual(live('CASE', '/claims/cases/k-1'), '/claims/cases/k-1');
  assert.strictEqual(
    live('BATCH', '/reconciliation/statements/b-1'),
    '/reconciliation/statements/b-1'
  );
  assert.strictEqual(
    live('TRANSACTION', '/discrepancies/d-1', 'TX-1'),
    '/search?type=TRANSACTION&q=TX-1'
  );
  for (const unsafe of ['//evil.example/x', 'https://evil.example/x', 'javascript:alert(1)', '']) {
    assert.strictEqual(live('ORDER', unsafe, 'O 1'), '/search?q=O+1', unsafe);
  }
  console.log('   ✅ Console activation opens live screens and rejects off-site URLs');

  console.log('\n================================================================');
  console.log('🎉 ALL 13 GLOBAL SEARCH UI & STATE SCENARIOS PASSED WITH ZERO ERRORS');
  console.log('================================================================');
}

runGlobalSearchTestSuite().catch((err) => {
  console.error('❌ Global search test suite failed:', err);
  process.exit(1);
});
