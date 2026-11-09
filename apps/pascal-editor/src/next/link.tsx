import type { AnchorHTMLAttributes } from 'react';

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean; replace?: boolean; scroll?: boolean };

/** Stands in for next/link, which this page does not have. */
export default function Link({ prefetch, replace, scroll, children, ...rest }: Props) {
  void prefetch;
  void replace;
  void scroll;
  return <a {...rest}>{children}</a>;
}
