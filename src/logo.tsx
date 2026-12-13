import { useTheme } from './theme';

/** The TabbyCats logo: the black cat in Black Cat mode, the tabby otherwise */
export function Logo({ className, alt = '' }: { className: string; alt?: string }) {
  const { dark } = useTheme();
  return <img className={className} src={dark ? '/pfp-black.png' : '/pfp-2.png'} alt={alt} />;
}
