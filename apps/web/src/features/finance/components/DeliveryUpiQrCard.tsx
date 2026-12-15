'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { Button, Card } from '@/components';
import { useToast } from '@/components/Toast/ToastProvider';

import { fetchDeliveryUpiQr, uploadDeliveryUpiQr } from '../services/finance.service';

export function DeliveryUpiQrCard() {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const { data: imageUrl, isLoading, refetch } = useQuery({
    queryKey: ['admin-finance-delivery-upi-qr'],
    queryFn: fetchDeliveryUpiQr,
    staleTime: 60_000,
  });

  const onPickFile = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    try {
      await uploadDeliveryUpiQr(file);
      await refetch();
      toast('Delivery UPI scanner updated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <Card title="Delivery UPI scanner">
      <p style={{ marginBottom: 'var(--ic-spacing-md)', color: 'var(--ic-text-secondary)' }}>
        Riders show this QR at delivery. The customer pays in any UPI app; the rider enters the
        amount and taps Amount paid.
      </p>
      {isLoading ? (
        <p>Loading…</p>
      ) : imageUrl ? (
        <img
          src={imageUrl}
          alt="Delivery UPI QR"
          style={{
            maxWidth: 240,
            width: '100%',
            height: 'auto',
            borderRadius: 'var(--ic-radius-md)',
            border: '1px solid var(--ic-border-default)',
            marginBottom: 'var(--ic-spacing-md)',
          }}
        />
      ) : (
        <p style={{ marginBottom: 'var(--ic-spacing-md)' }}>No scanner uploaded yet.</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => void onPickFile(e.target.files?.[0] ?? null)}
      />
      <Button
        variant="secondary"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? 'Uploading…' : imageUrl ? 'Replace image' : 'Upload UPI QR'}
      </Button>
    </Card>
  );
}