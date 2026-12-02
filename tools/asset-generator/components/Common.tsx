import { useEffect, useState } from 'react';
import { Chip } from '@gdk/ui';
import { reviewLabel } from '../logic';
import type { ReviewStatus, StoredImage } from '../types';

export function AssetImage({ image, alt, className = '' }: { image: StoredImage; alt: string; className?: string }) {
  const [preview, setPreview] = useState<{ content: Blob; url: string }>();
  const { content } = image;
  useEffect(() => {
    const url = URL.createObjectURL(content);
    setPreview({ content, url });
    return () => URL.revokeObjectURL(url);
  }, [content]);
  return <img className={className} src={preview?.content === content ? preview.url : undefined} alt={alt} width={image.width} height={image.height} draggable={false} />;
}

export function ReviewChip({ status }: { status: ReviewStatus }) {
  const tone = status === 'approved' ? 'green' : status === 'pending' ? 'amber' : status === 'changes-requested' ? 'purple' : 'dim';
  return <Chip tone={tone}>{reviewLabel(status)}</Chip>;
}

export function EmptyState({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return <div className="ag-empty"><strong>{title}</strong><p>{detail}</p>{action}</div>;
}
