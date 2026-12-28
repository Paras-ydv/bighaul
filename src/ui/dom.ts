type Child = Node | string | false | null | undefined;
type Props<T> = Partial<Omit<T, 'style'>> & { class?: string; style?: string; data?: Record<string, string> };

/** Creates an element with properties and children; falsy children are skipped. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
) {
  const el = document.createElement(tag);
  const { class: cls, style, data, ...rest } = props;
  if (cls) el.className = cls;
  if (style) el.style.cssText = style;
  if (data) Object.assign(el.dataset, data);
  Object.assign(el, rest);
  el.append(...children.filter((c): c is Node | string => c !== false && c != null));
  return el;
}
