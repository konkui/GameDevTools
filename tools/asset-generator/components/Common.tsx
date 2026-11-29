import { useEffect, useMemo } from 'react';
import { Chip } from '@gdk/ui';
import { reviewLabel } from '../logic';
import type { ReviewStatus, StoredImage } from '../types';

export function AssetImage({ image, alt, className = '' }: { image: StoredImage; alt: string; className?: string }) {
  const url = useMemo(() => URL.createObjectURL(image.content), [image.content]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img className={className} src={url} alt={alt} width={image.width} height={image.height} draggable={false} />;
}

export function ReviewChip({ status }: { status: ReviewStatus }) {
  const tone = status === 'approved' ? 'green' : status === 'pending' ? 'amber' : status === 'changes-requested' ? 'purple' : 'dim';
  return <Chip tone={tone}>{reviewLabel(status)}</Chip>;
}

export function EmptyState({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return <div className="ag-empty"><strong>{title}</strong><p>{detail}</p>{action}</div>;
}
