type ContentBlock = { kind: 'paragraph' | 'heading'; text: string } | { kind: 'list'; items: string[] };

export function parseOfficialNewsContent(content: string): ContentBlock[] {
	const blocks: ContentBlock[] = [];
	let separated = false;
	for (const line of content.replace(/\r\n?/gu, '\n').split('\n')) {
		const text = line.trim();
		if (!text) {
			separated = true;
			continue;
		}
		const previous = separated ? undefined : blocks.at(-1);
		separated = false;
		if (text.startsWith('## ')) {
			blocks.push({ kind: 'heading', text: text.slice(3).trimStart() });
		} else if (text.startsWith('- ')) {
			const item = text.slice(2).trimStart();
			if (previous?.kind === 'list') previous.items.push(item);
			else blocks.push({ kind: 'list', items: [item] });
		} else if (previous?.kind === 'paragraph') {
			previous.text += `\n${line}`;
		} else {
			blocks.push({ kind: 'paragraph', text: line });
		}
	}
	return blocks;
}
