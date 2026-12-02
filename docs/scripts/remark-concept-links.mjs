import { findAndReplace } from 'mdast-util-find-and-replace';
import { conceptLinks } from '../src/lib/concept-links.mjs';

const destinations = new Map();
for (const [url, ...terms] of conceptLinks) {
  for (const term of terms) destinations.set(term.toLowerCase(), url);
}

const terms = [...destinations.keys()]
  .sort((a, b) => b.length - a.length)
  .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const pattern = new RegExp(`\\b(?:${terms.join('|')})\\b`, 'gi');

export function remarkConceptLinks() {
  return (tree) => {
    const linked = new Set();
    findAndReplace(
      tree,
      [
        pattern,
        (value) => {
          const url = destinations.get(value.toLowerCase());
          if (linked.has(url)) return false;
          linked.add(url);
          return { type: 'link', url, children: [{ type: 'text', value }] };
        },
      ],
      {
        ignore: [
          'heading',
          'link',
          'linkReference',
          'mdxJsxTextElement',
          'mdxJsxFlowElement',
        ],
      }
    );
  };
}
