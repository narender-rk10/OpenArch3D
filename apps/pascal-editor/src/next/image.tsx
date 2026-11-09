import type { ImgHTMLAttributes } from 'react';

type Props = ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; priority?: boolean; unoptimized?: boolean; quality?: number };

/** Stands in for next/image, which this page does not have. */
export default function Image({ fill, priority, unoptimized, quality, style, ...rest }: Props) {
  void priority;
  void unoptimized;
  void quality;
  return <img {...rest} style={fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style} />;
}
