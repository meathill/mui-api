// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@/lib/api';
import { renderWithIntl } from '@/test/render-with-intl';
import { UserTable } from './user-table';

// next-intl 的 Link 依赖 next/navigation 的 App Router context，纯 vitest 环境下无法解析；
// 这里换成纯 <a> 展示层 mock，不影响本测试要验证的链接与操作回调。
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function createUser(overrides: Partial<UserInfo> = {}): UserInfo {
  return {
    userId: 'user-1',
    email: 'user-1@test.com',
    balance: 12.3456,
    concurrency: 2,
    isSuspended: false,
    maxConcurrency: 5,
    rateMultiplier: 1,
    createdAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderTable(user: UserInfo, handlers: Partial<Parameters<typeof UserTable>[0]> = {}) {
  return renderWithIntl(
    <UserTable
      users={[user]}
      sortField={null}
      sortDirection="desc"
      onSort={vi.fn()}
      onEdit={vi.fn()}
      onSuspend={vi.fn()}
      onUnsuspend={vi.fn()}
      onAdjustBalance={vi.fn()}
      hasSearch={false}
      {...handlers}
    />,
  );
}

describe('UserTable', () => {
  it('邮箱链接指向用户详情页', () => {
    renderTable(createUser());
    expect(screen.getByRole('link', { name: 'user-1@test.com' })).toHaveAttribute('href', '/admin/users/user-1');
  });

  it('编辑、禁用、调整余额三个图标按钮分别触发对应回调', async () => {
    const user = createUser();
    const onEdit = vi.fn();
    const onSuspend = vi.fn();
    const onAdjustBalance = vi.fn();
    renderTable(user, { onEdit, onSuspend, onAdjustBalance });

    const userEventSetup = userEvent.setup();
    await userEventSetup.click(screen.getByRole('button', { name: '编辑' }));
    await userEventSetup.click(screen.getByRole('button', { name: '禁用' }));
    await userEventSetup.click(screen.getByRole('button', { name: '调整余额' }));

    expect(onEdit).toHaveBeenCalledWith(user);
    expect(onSuspend).toHaveBeenCalledWith(user);
    expect(onAdjustBalance).toHaveBeenCalledWith(user);
  });

  it('已暂停用户显示解除暂停按钮而不是禁用按钮', async () => {
    const user = createUser({ isSuspended: true });
    const onUnsuspend = vi.fn();
    renderTable(user, { onUnsuspend });

    expect(screen.queryByRole('button', { name: '禁用' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '解除暂停' }));
    expect(onUnsuspend).toHaveBeenCalledWith(user);
  });
});
