import { ForjaWordmark, LienzoWordmark } from './icons.tsx';
import type { Product } from './product-origin.ts';
import './product-label.css';

export function ProductLabel({ product }: { product: Product }) {
  return <span className="product-label" data-product={product}>
    {product === 'FORJA' ? <ForjaWordmark width={56} height={12} /> : <LienzoWordmark width={64} height={12} />}
  </span>;
}
