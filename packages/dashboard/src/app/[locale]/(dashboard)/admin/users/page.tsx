'use client';

import { formatBalance } from '@muirouter/shared-db/money';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { TableSkeleton } from '@/components/admin/admin-skeletons';
import { UserBalanceAdjustDialog } from '@/components/admin/user-balance-adjust-dialog';
import { UserEditDialog } from '@/components/admin/user-edit-dialog';
import { PageHeader } from '@/components/page-header';
import { Spinner } from '@/components/ui/spinner';
import { toastManager } from '@/components/ui/toast';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAsyncResource } from '@/hooks/use-async-resource';
import { Link } from '@/i18n/navigation';
import { api, type Pagination, type UserInfo } from '@/lib/api';
import { type SortDirection, type SortField, UserTable } from './user-table';

const PAGE_SIZE = 20;
const EMPTY_PAGINATION: Pagination = { page: 1, pageSize: PAGE_SIZE, total: 0, totalPages: 1 };

type UsersResponse = { users: UserInfo[]; pagination?: Pagination; cursor?: string | null };

export default function UsersPage() {
  const t = useTranslations('adminUsers');
  const te = useTranslations('errors');
  const tc = useTranslations('common');

  // 充值
  const [rechargeEmail, setRechargeEmail] = useState('');
  const [rechargeAmount, setRechargeAmount] = useState('');
  const [rechargeNote, setRechargeNote] = useState('');
  const [recharging, setRecharging] = useState(false);

  // 搜索（输入值与防抖后实际请求值分离）
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // 分页（服务端）
  const [page, setPage] = useState(1);

  // 排序：email/createdAt 为服务端排序（数据库生效），balance/rateMultiplier 为 KV 字段，仅当前页客户端排序
  const [sortField, setSortField] = useState<SortField | null>('createdAt');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  // 编辑弹窗
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserInfo | null>(null);

  // 调整余额弹窗
  const [adjustDialogOpen, setAdjustDialogOpen] = useState(false);
  const [adjustingUser, setAdjustingUser] = useState<UserInfo | null>(null);

  // 禁用确认弹窗
  const [suspendDialogOpen, setSuspendDialogOpen] = useState(false);
  const [suspendingUser, setSuspendingUser] = useState<UserInfo | null>(null);
  const [suspending, setSuspending] = useState(false);

  // 错误弹窗
  const [errorDialogOpen, setErrorDialogOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // 防抖：输入 300ms 后才触发服务端搜索
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // 搜索变化回到第 1 页
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const isDbSortable = sortField === 'email' || sortField === 'createdAt';
  const fetchUsers = useCallback(async (): Promise<UsersResponse> => {
    const res = await api.getUsers({
      page,
      pageSize: PAGE_SIZE,
      q: debouncedSearch || undefined,
      ...(isDbSortable && sortField ? { sortBy: sortField, sortDir: sortDirection } : {}),
    });
    return res as UsersResponse;
  }, [page, debouncedSearch, isDbSortable, sortField, sortDirection]);

  const {
    data: response,
    loading,
    error,
    reload: loadUsers,
  } = useAsyncResource<UsersResponse>(fetchUsers, { users: [], pagination: EMPTY_PAGINATION });

  const users = response.users ?? [];
  const pagination = response.pagination ?? EMPTY_PAGINATION;

  // DB 字段由服务端排序，KV 字段（balance/rateMultiplier）仅当前页客户端排序
  const sortedUsers = useMemo(() => {
    if (!sortField) return users;
    // email/createdAt 已由数据库排好，直接返回
    if (sortField === 'email' || sortField === 'createdAt') return users;
    return [...users].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'balance':
          cmp = a.balance - b.balance;
          break;
        case 'rateMultiplier':
          cmp = a.rateMultiplier - b.rateMultiplier;
          break;
        default:
          return 0;
      }
      return sortDirection === 'desc' ? -cmp : cmp;
    });
  }, [users, sortField, sortDirection]);

  function handleSort(field: SortField) {
    const wasDbSortable = field === 'email' || field === 'createdAt';
    if (sortField === field) {
      if (sortDirection === 'desc') {
        setSortDirection('asc');
      } else {
        setSortField(null);
      }
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
    // DB 排序切换时回到第 1 页，避免停留在越界页
    if (wasDbSortable || sortField === 'email' || sortField === 'createdAt') {
      setPage(1);
    }
  }

  async function handleRecharge(e: React.FormEvent) {
    e.preventDefault();
    setRecharging(true);
    try {
      const result = await api.recharge(rechargeEmail, Number(rechargeAmount), rechargeNote || undefined);
      toastManager.add({ title: te('rechargeSuccess', { balance: formatBalance(result.balance) }), type: 'success' });
      setRechargeEmail('');
      setRechargeAmount('');
      setRechargeNote('');
      loadUsers();
    } catch (err) {
      toastManager.add({ title: err instanceof Error ? err.message : te('rechargeFailed'), type: 'error' });
    } finally {
      setRecharging(false);
    }
  }

  function handleEdit(user: UserInfo) {
    setEditingUser(user);
    setEditDialogOpen(true);
  }

  function handleAdjustBalance(user: UserInfo) {
    setAdjustingUser(user);
    setAdjustDialogOpen(true);
  }

  async function handleSuspend() {
    if (!suspendingUser) return;
    setSuspending(true);
    try {
      await api.suspendUser(suspendingUser.userId);
      setSuspendDialogOpen(false);
      loadUsers();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : te('operationFailed'));
      setErrorDialogOpen(true);
    } finally {
      setSuspending(false);
    }
  }

  async function handleUnsuspend(user: UserInfo) {
    try {
      await api.unsuspendUser(user.userId);
      loadUsers();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : te('operationFailed'));
      setErrorDialogOpen(true);
    }
  }

  return (
    <div>
      <PageHeader eyebrow="Admin · Users" title={t('title')} />

      {/* 错误弹窗 */}
      <AlertDialog open={errorDialogOpen} onOpenChange={setErrorDialogOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{te('operationFailed')}</AlertDialogTitle>
            <AlertDialogDescription>{errorMessage}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button>{te('confirm')}</Button>} />
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      {/* 编辑弹窗 */}
      <UserEditDialog open={editDialogOpen} onOpenChange={setEditDialogOpen} user={editingUser} onSuccess={loadUsers} />

      {/* 调整余额弹窗 */}
      <UserBalanceAdjustDialog
        open={adjustDialogOpen}
        onOpenChange={setAdjustDialogOpen}
        user={adjustingUser}
        onSuccess={loadUsers}
      />

      {/* 禁用确认弹窗 */}
      <AlertDialog open={suspendDialogOpen} onOpenChange={setSuspendDialogOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmSuspendTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirmSuspendDescription', { email: suspendingUser?.email ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button variant="outline" disabled={suspending}>
                  {tc('cancel')}
                </Button>
              }
            />
            <Button variant="destructive" onClick={handleSuspend} disabled={suspending}>
              {suspending && <Spinner className="mr-2 size-4" />}
              {t('suspend')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      {/* 充值 */}
      <Card className="p-4 mb-4">
        <h3 className="font-medium mb-3">{t('recharge')}</h3>
        <form onSubmit={handleRecharge} className="flex gap-3 items-end">
          <div>
            <label className="block text-xs text-muted-foreground mb-1">{t('email')}</label>
            <Input type="email" value={rechargeEmail} onChange={(e) => setRechargeEmail(e.target.value)} required />
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">{t('amount')}</label>
            <Input
              type="number"
              step="0.01"
              value={rechargeAmount}
              onChange={(e) => setRechargeAmount(e.target.value)}
              className="w-28"
              placeholder="正数为充值，负数为扣减"
              required
            />
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">{t('note')}</label>
            <Input
              type="text"
              value={rechargeNote}
              onChange={(e) => setRechargeNote(e.target.value)}
              placeholder={t('optional')}
              className="w-40"
            />
          </div>
          <Button type="submit" disabled={recharging}>
            {recharging && <Spinner className="mr-2 size-4" />}
            {t('recharge')}
          </Button>
        </form>
      </Card>

      {/* 充值记录链接 */}
      <div className="mb-4">
        <Link prefetch={false} href="/admin/recharge" className="text-sm text-primary hover:underline">
          {t('viewRechargeHistory')}
        </Link>
      </div>

      {/* 搜索栏：服务端 email 搜索 */}
      <div className="relative mb-4 max-w-sm">
        <MagnifyingGlass className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('searchPlaceholder')}
          className="pl-9"
        />
      </div>

      {error && <p className="text-destructive mb-4">{error}</p>}
      {loading ? (
        <TableSkeleton rows={8} cols={7} />
      ) : (
        <>
          <UserTable
            users={sortedUsers}
            sortField={sortField}
            sortDirection={sortDirection}
            onSort={handleSort}
            onEdit={handleEdit}
            onSuspend={(user) => {
              setSuspendingUser(user);
              setSuspendDialogOpen(true);
            }}
            onUnsuspend={handleUnsuspend}
            onAdjustBalance={handleAdjustBalance}
            hasSearch={!!debouncedSearch}
          />

          {/* 分页：服务端驱动 */}
          <div className="flex items-center justify-between mt-3">
            <span className="text-sm text-muted-foreground">
              {t('pagination', { count: pagination.total, page: pagination.page, totalPages: pagination.totalPages })}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setPage((p) => p - 1)} disabled={pagination.page <= 1}>
                {t('prev')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => p + 1)}
                disabled={pagination.page >= pagination.totalPages}
              >
                {t('next')}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
