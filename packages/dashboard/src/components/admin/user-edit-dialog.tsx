'use client';

import { useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toastManager } from '@/components/ui/toast';
import { api, type UserInfo } from '@/lib/api';

export function UserEditDialog({
  open,
  onOpenChange,
  user,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: UserInfo | null;
  onSuccess: () => void;
}) {
  const t = useTranslations('adminUsers');
  const te = useTranslations('errors');
  const [maxConcurrency, setMaxConcurrency] = useState('3');
  const [rateMultiplier, setRateMultiplier] = useState('1');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open && user) {
      setMaxConcurrency(String(user.maxConcurrency));
      setRateMultiplier(String(user.rateMultiplier));
    }
  }, [open, user]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;

    setPending(true);
    try {
      await Promise.all([
        api.setConcurrency(user.userId, Number(maxConcurrency)),
        api.setRateMultiplier(user.userId, Number(rateMultiplier)),
      ]);
      toastManager.add({ title: te('updateSuccess'), type: 'success' });
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      toastManager.add({ title: err instanceof Error ? err.message : te('operationFailed'), type: 'error' });
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t('editUser')}</DialogTitle>
          <DialogDescription>{user?.email}</DialogDescription>
        </DialogHeader>
        <form id="user-edit-form" onSubmit={handleSubmit} className="grid grid-cols-2 gap-4 px-6">
          <div>
            <label className="block text-xs text-muted-foreground mb-1">{t('maxConcurrency')}</label>
            <Input
              type="number"
              min="1"
              max="100"
              value={maxConcurrency}
              onChange={(e) => setMaxConcurrency(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">{t('rateMultiplier')}</label>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={rateMultiplier}
              onChange={(e) => setRateMultiplier(e.target.value)}
              required
            />
            <p className="text-xs text-muted-foreground mt-1">{t('rateMultiplierHint')}</p>
          </div>
        </form>
        <DialogFooter variant="bare">
          <DialogClose
            render={
              <Button variant="outline" disabled={pending}>
                {t('cancel')}
              </Button>
            }
          />
          <Button type="submit" form="user-edit-form" disabled={pending}>
            {pending && <Spinner className="mr-2 size-4" />}
            {t('update')}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
