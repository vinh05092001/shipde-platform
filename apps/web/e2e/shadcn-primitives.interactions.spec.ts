import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// FEAT-COM-13: the shadcn primitives in a gallery page built from the real components and the
// real globals.css, so keyboard, focus, commit-once and axe are checked in a browser.
const ORIGIN = 'http://shadcn-primitives.test';
let bundle: { script: string; css: string } | null = null;

async function build(): Promise<{ script: string; css: string }> {
  if (bundle) return bundle;
  const webRoot = resolve(process.cwd());
  const require = createRequire(resolve(webRoot, 'package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const globalsPath = resolve(webRoot, 'src/app/globals.css');
  const source = readFileSync(globalsPath, 'utf8').replace(/^@import url\([^)]*\);\r?\n/m, '');
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `shadcn-primitives-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { Bell, Pencil, Settings, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../../src/components/ui/button';
import { DateRangePicker } from '../../src/components/ui/date-range-picker';
import { Sheet } from '../../src/components/ui/sheet';
import { ConfirmDialog } from '../../src/components/ui/OperationalComponents';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../src/components/ui/select';
import { AccountMenu } from '../../src/components/shell/AccountMenu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TruncateText } from '../../src/components/ui/table';
import { StatusBadge } from '../../src/components/ui/StatusBadge';
import { CarrierChip } from '../../src/components/ui/carrier-chip';
import { FilterBar } from '../../src/components/ui/FilterBar';

const calls = [];
window.__calls = calls;
function Gallery() {
  const [range, setRange] = React.useState(null);
  const [sheet, setSheet] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [created, setCreated] = React.useState({ from: '', to: '' });
  return (
    <main id="shell-content" className="console-page" style={{ padding: 24 }}>
      <h1>Thư viện thành phần</h1>
      <section aria-label="Khoảng ngày" style={{ marginTop: 16 }}>
        <DateRangePicker
          testId="drp"
          label="Ngày tạo"
          value={range}
          today={new Date(2026, 11, 10)}
          onChange={(next) => { calls.push(next); setRange(next); }}
        />
      </section>
      <FilterBar
        label="Lọc vận đơn"
        idPrefix="fb"
        fields={[{ id: 'created_from', toId: 'created_to', kind: 'date-range', label: 'Ngày tạo đơn', value: created.from, toValue: created.to }]}
        onChange={(id, value) => calls.push(['change', id, value])}
        onRangeChange={(fromId, from, toId, to) => { calls.push(['range', fromId, from, toId, to]); setCreated({ from, to }); }}
        onClear={() => { calls.push('clear'); setCreated({ from: '', to: '' }); }}
      />
      <section aria-label="Nút" style={{ display: 'flex', gap: 8, marginTop: 16 }}>
        <Button data-testid="primary">Tạo đơn</Button>
        <Button variant="secondary" data-testid="open-sheet" onClick={() => setSheet(true)}>Mở hộp thoại</Button>
        <Button variant="destructive" data-testid="open-confirm" onClick={() => setConfirm(true)}>Tạm dừng</Button>
        <IconButton icon={Pencil} aria-label="Sửa đơn" data-testid="icon-edit" />
        <IconButton icon={Trash2} aria-label="Xóa đơn" />
      </section>
      <Tabs defaultValue="open" style={{ marginTop: 16 }}>
        <TabsList aria-label="Trạng thái ngoại lệ">
          <TabsTrigger value="open" count={12}>Cần xử lý</TabsTrigger>
          <TabsTrigger value="retry" count={4}>Chờ giao lại</TabsTrigger>
          <TabsTrigger value="all" count={53}>Tất cả</TabsTrigger>
        </TabsList>
        <TabsContent value="open">Danh sách cần xử lý</TabsContent>
        <TabsContent value="retry">Danh sách chờ giao lại</TabsContent>
        <TabsContent value="all">Tất cả ngoại lệ</TabsContent>
      </Tabs>
      <div style={{ marginTop: 16 }}>
        <label htmlFor="carrier-select" style={{ display: 'block' }}>Hãng vận chuyển</label>
        <Select defaultValue="GHN">
          <SelectTrigger id="carrier-select" data-testid="select"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="GHN">GHN</SelectItem>
            <SelectItem value="GHTK">GHTK</SelectItem>
            <SelectItem value="VIETTEL_POST">Viettel Post</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div style={{ marginTop: 16 }}>
        <AccountMenu
          fullName="Nguyễn Văn An"
          roleLabel="Chủ shop"
          targets={[{ href: '/settings/profile', label: 'Hồ sơ cá nhân', icon: Settings }, { href: '/settings/notifications', label: 'Thông báo', icon: Bell }]}
          onLogout={() => calls.push('logout')}
        />
      </div>
      <div style={{ marginTop: 16, width: 360 }}>
        <Table>
          <TableHeader><TableRow><TableHead>Hãng</TableHead><TableHead>Địa chỉ</TableHead><TableHead>Trạng thái</TableHead></TableRow></TableHeader>
          <TableBody>
            <TableRow>
              <TableCell><CarrierChip code="VIETTEL_POST" /></TableCell>
              <TableCell style={{ maxWidth: 140 }}><TruncateText text="Số 12 ngõ 34 phố Nguyễn Trãi, phường Thượng Đình, quận Thanh Xuân, Hà Nội, Việt Nam" /></TableCell>
              <TableCell><StatusBadge tone="info" label="Đang giao" icon="auto" /></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <Sheet open={sheet} onOpenChange={setSheet} title="Xuất danh sách">
        <div className="space-y-3 p-4">
          <label htmlFor="sheet-name" style={{ display: 'block' }}>Tên tệp</label>
          <input id="sheet-name" className="modern-input" data-testid="sheet-input" />
          <Button data-testid="sheet-submit" onClick={() => setSheet(false)}>Xuất CSV</Button>
        </div>
      </Sheet>
      <ConfirmDialog
        isOpen={confirm}
        title="Tạm dừng nhân viên?"
        message="Nhân viên sẽ không đăng nhập được cho đến khi kích hoạt lại."
        confirmLabel="Tạm dừng"
        cancelLabel="Hủy"
        isDanger
        onConfirm={() => { calls.push('confirm'); setConfirm(false); }}
        onCancel={() => setConfirm(false)}
      />
    </main>
  );
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Gallery /></React.StrictMode>);
`,
    'utf8'
  );
  try {
    const script = execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--format=iife',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="development"',
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
    const compiled = await postcss([tailwind({ base: webRoot })]).process(source, {
      from: globalsPath,
    });
    bundle = { script, css: compiled.css as string };
  } finally {
    rmSync(entry, { force: true });
  }
  return bundle;
}

const problems: string[] = [];

async function open(page: Page, width = 1440) {
  const { script, css: style } = await build();
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="vi"><head><title>Thư viện thành phần</title><style>${style}</style></head><body><div id="root"></div></body></html>`,
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await expect(page.getByRole('heading', { name: 'Thư viện thành phần' })).toBeVisible();
}
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls);
const day = (page: Page, label: string) => page.locator(`button[data-day="${label}"]`).first();

test.beforeEach(() => {
  problems.length = 0;
});
test.afterEach(() => {
  expect(problems).toEqual([]);
});

test('date range: two months on desktop, first click waits, second click commits once', async ({
  page,
}) => {
  await open(page);
  const trigger = page.getByTestId('drp');
  await expect(trigger).toHaveAccessibleName('Ngày tạo: Chọn khoảng ngày');
  await trigger.click();
  const popover = page.getByTestId('drp-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('grid')).toHaveCount(2);
  await expect(popover.getByRole('grid').first()).toHaveAccessibleName('Tháng 11/2026');
  await day(page, '4/12/2026').click();
  await expect(popover.locator('p[aria-live="polite"]')).toHaveText(
    'Đã chọn 04/12/2026 · chọn ngày thứ hai'
  );
  expect(await calls(page)).toEqual([]);
  await day(page, '10/12/2026').click();
  await expect(popover).toBeHidden();
  expect(await calls(page)).toEqual([{ from: '2026-12-04', to: '2026-12-10' }]);
  await expect(trigger).toHaveText('04/12/2026 – 10/12/2026');
  await expect(trigger).toBeFocused();
});

test('date range: presets commit at once and Xóa clears with one null', async ({ page }) => {
  await open(page);
  const trigger = page.getByTestId('drp');
  await trigger.click();
  await page.getByTestId('drp-preset-last7').click();
  await expect(trigger).toHaveText('04/12/2026 – 10/12/2026');
  await trigger.click();
  await expect(page.getByTestId('drp-preset-last7')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('drp-preset-thisMonth').click();
  await trigger.click();
  await page.getByTestId('drp-clear').click();
  expect(await calls(page)).toEqual([
    { from: '2026-12-04', to: '2026-12-10' },
    { from: '2026-12-01', to: '2026-12-10' },
    null,
  ]);
  await expect(trigger).toHaveText('Chọn khoảng ngày');
});

test('date range: keyboard picks a range, Escape drops a half-picked one', async ({ page }) => {
  await open(page);
  const trigger = page.getByTestId('drp');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('drp-popover')).toBeVisible();
  await day(page, '10/12/2026').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('drp-popover')).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await calls(page)).toEqual([]);

  await page.keyboard.press('Enter');
  await day(page, '1/12/2026').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect(await calls(page)).toEqual([{ from: '2026-12-01', to: '2026-12-10' }]);
});

test('date range: one month on a 390px phone, inside the viewport, axe clean', async ({ page }) => {
  await open(page, 390);
  await page.getByTestId('drp').click();
  const popover = page.getByTestId('drp-popover');
  await expect(popover.getByRole('grid')).toHaveCount(1);
  const box = await popover.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
});

test('buttons show a 2px brand focus ring on keyboard focus', async ({ page }) => {
  await open(page);
  await page.getByTestId('fb-created_from').focus();
  await page.keyboard.press('Tab');
  const ring = await page.getByTestId('primary').evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.outlineStyle, style.outlineWidth, style.outlineColor];
  });
  expect(ring).toEqual(['solid', '2px', 'rgb(194, 56, 7)']);
});

test('IconButton has a name and repeats it in a tooltip on focus', async ({ page }) => {
  await open(page);
  await page.getByTestId('icon-edit').focus();
  await expect(page.getByRole('tooltip')).toHaveText('Sửa đơn');
  await expect(page.getByTestId('icon-edit')).toHaveAccessibleName('Sửa đơn');
});

test('legacy Sheet is a Radix dialog: named, traps Tab, Escape returns focus', async ({ page }) => {
  await open(page);
  const opener = page.getByTestId('open-sheet');
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Xuất danh sách' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Đóng Xuất danh sách' })).toBeVisible();
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  const axe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('legacy Sheet is a bottom sheet on a phone', async ({ page }) => {
  await open(page, 390);
  await page.getByTestId('open-sheet').click();
  const dialog = page.getByRole('dialog');
  // Wait for the slide-up to finish, then the sheet sits on the bottom edge at full width.
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box && [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)];
    })
    .toEqual([0, 390, 844]);
});

test('ConfirmDialog: filled red confirm only inside the dialog, cancel closes', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('open-confirm').click();
  const dialog = page.getByRole('dialog', { name: 'Tạm dừng nhân viên?' });
  await expect(dialog).toHaveAccessibleDescription(
    'Nhân viên sẽ không đăng nhập được cho đến khi kích hoạt lại.'
  );
  await expect(dialog.getByRole('button', { name: 'Tạm dừng' })).toHaveClass(/btn-danger-solid/);
  const axe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole('button', { name: 'Tạm dừng' }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page)).toEqual(['confirm']);
});

test('tabs move with arrow keys; select and account menu work by keyboard', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: /Cần xử lý/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Chờ giao lại/ })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(page.getByRole('tabpanel')).toHaveText('Danh sách chờ giao lại');

  await page.getByTestId('select').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: 'Viettel Post' }).click();
  await expect(page.getByTestId('select')).toHaveText(/Viettel Post/);

  const trigger = page.getByRole('button', { name: 'Menu tài khoản' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Hồ sơ cá nhân' })).toBeVisible();
  // The open menu is modal (Radix hides the rest with aria-hidden), so audit the menu itself.
  const axe = await new AxeBuilder({ page }).include('[role="menu"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('long cell text clamps to two lines with the full text in a tooltip', async ({ page }) => {
  await open(page);
  const cell = page.locator('[data-slot="truncate-text"]');
  await expect(cell).toHaveAttribute('tabindex', '0');
  const lines = await cell.evaluate(
    (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)
  );
  expect(Math.round(lines)).toBeLessThanOrEqual(2);
  await cell.focus();
  await expect(page.getByRole('tooltip')).toContainText('quận Thanh Xuân');
});

test('FilterBar date-range applies both ends in one call and its chip clears both', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('fb-created_from').click();
  await page.getByRole('button', { name: '30 ngày' }).click();
  await expect(page.getByTestId('fb-chip-created_from')).toHaveText(
    /Ngày tạo đơn: \d{2}\/\d{2}\/\d{4} – \d{2}\/\d{2}\/\d{4}/
  );
  await page.getByRole('button', { name: /^Bỏ lọc Ngày tạo đơn/ }).click();
  const seen = (await calls(page)) as unknown[][];
  expect(seen).toHaveLength(2);
  expect(seen[0].slice(0, 2)).toEqual(['range', 'created_from']);
  expect(seen[0][3]).toBe('created_to');
  expect(seen[1]).toEqual(['range', 'created_from', '', 'created_to', '']);
});
