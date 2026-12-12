<template>
	<section v-if="allowed" class="game-editor">
		<button class="button" type="button" :aria-expanded="open" @click="toggle">{{ words.editor }}</button>
		<div v-if="open" class="editor-fields" :aria-busy="busy">
			<p v-if="error" role="alert">{{ error }}</p>
			<p v-if="saved" role="status">{{ words.saved }}</p>
			<div class="editor-actions">
				<button type="button" :disabled="busy" @click="newDraft">{{ words.create }}</button>
				<button type="button" :disabled="busy" @click="run(() => loadList())">{{ words.refresh }}</button>
			</div>
			<label>
				{{ words.article }}
				<select :value="selected?.id ?? ''" :disabled="busy" @change="choose">
					<option value="">{{ words.choose }}</option>
					<option v-for="item in articles" :key="item.id" :value="item.id">{{ item.listTitle ?? item.slug }}</option>
				</select>
			</label>
			<button v-if="hasMore" type="button" :disabled="busy" @click="run(() => loadList(true))">
				{{ t('officialNews.more') }}
			</button>
			<form v-if="creating" class="editor-fields" @submit.prevent="create">
				<label
					>{{ words.slug }} <input v-model.trim="slug" required maxlength="120" pattern="[a-z0-9]+(-[a-z0-9]+)*"
				/></label>
				<label
					>{{ words.category }}
					<select v-model="category">
						<option v-for="kind in categories" :key="kind" :value="kind">
							{{ t(`officialNews.category.${kind}`) }}
						</option>
					</select></label
				>
				<button type="submit" :disabled="busy">{{ words.create }}</button>
			</form>
			<form v-else-if="selected" class="editor-fields" @submit.prevent="saveTranslation">
				<p>{{ selected.slug }} · {{ selected.isPublished ? words.published : words.draft }}</p>
				<label
					>{{ words.language }}
					<select v-model="language" :disabled="busy" @change="fillTranslation">
						<option v-for="lang in languages" :key="lang">{{ lang }}</option>
					</select></label
				>
				<label>{{ words.title }} <input v-model="title" required maxlength="255" /></label>
				<label>{{ words.content }} <textarea v-model="content" required maxlength="20000" rows="8" /></label>
				<div class="editor-actions">
					<button type="submit" :disabled="busy">
						{{ words.save }}
					</button>
					<button type="button" :aria-expanded="preview" @click="preview = !preview">{{ words.preview }}</button>
				</div>
				<div v-if="preview" class="editor-preview">
					<h2>{{ title }}</h2>
					<template v-for="(block, index) in blocks" :key="index">
						<h3 v-if="block.kind === 'heading'">{{ block.text }}</h3>
						<ul v-else-if="block.kind === 'list'">
							<li v-for="(item, position) in block.items" :key="position">{{ item }}</li>
						</ul>
						<p v-else>{{ block.text }}</p>
					</template>
				</div>
				<div v-if="!selected.isPublished && selected.translations.length" class="editor-fields">
					<label>{{ words.publishAt }} <input v-model="publishAt" type="datetime-local" /></label>
					<button type="button" :disabled="busy" @click="publish">{{ words.publish }}</button>
				</div>
			</form>
			<GameNewsImageEditor
				v-if="selected"
				:key="`image-${selected.id}:${selected.revision}`"
				:stored-image="
					selected.hasImage ? `${API_BASE}${editor}/articles/${selected.id}/image?v=${selected.revision}` : undefined
				"
				:busy="busy"
				@save="saveImage"
			/>
			<GameNewsPollEditor
				v-if="selected"
				:key="`${selected.id}:${selected.revision}`"
				:poll="selected.poll ?? null"
				:busy="busy"
				@save="savePoll"
			/>
		</div>
	</section>
</template>

<script setup lang="ts">
import { isAxiosError } from 'axios';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import { api, API_BASE } from '../../utils/http';
import { parseOfficialNewsContent } from '../../utils/officialNewsContent';
import GameNewsImageEditor from './GameNewsImageEditor.vue';
import GameNewsPollEditor from './GameNewsPollEditor.vue';

const labels = {
	ES: {
		editor: 'Editar noticias',
		create: 'Crear borrador',
		refresh: 'Actualizar lista',
		article: 'Noticia',
		choose: 'Elegir noticia',
		slug: 'Identificador (letras minúsculas y guiones)',
		category: 'Categoría',
		language: 'Idioma de la traducción',
		title: 'Título',
		content: 'Contenido',
		published: 'Publicada o programada',
		draft: 'Borrador',
		save: 'Guardar traducción',
		preview: 'Vista previa',
		publish: 'Publicar o programar',
		publishAt: 'Fecha y hora locales (opcional)',
		saved: 'Cambios guardados.',
		failed: 'No se pudo completar la operación. Comprueba los datos e inténtalo de nuevo.',
		conflict: 'La noticia cambió o la operación no está disponible. Revisa la versión actual.',
		limited: 'Demasiados intentos. Inténtalo en unos minutos.'
	},
	EN: {
		editor: 'Edit news',
		create: 'Create draft',
		refresh: 'Refresh list',
		article: 'News article',
		choose: 'Choose an article',
		slug: 'Identifier (lowercase letters and hyphens)',
		category: 'Category',
		language: 'Translation language',
		title: 'Title',
		content: 'Content',
		published: 'Published or scheduled',
		draft: 'Draft',
		save: 'Save translation',
		preview: 'Preview',
		publish: 'Publish or schedule',
		publishAt: 'Local date and time (optional)',
		saved: 'Changes saved.',
		failed: 'The operation failed. Check your input and try again.',
		conflict: 'The article changed or the action is unavailable. Check the current version.',
		limited: 'Too many attempts. Try again in a few minutes.'
	},
	FR: {
		editor: 'Modifier les actualités',
		create: 'Créer un brouillon',
		refresh: 'Actualiser la liste',
		article: 'Actualité',
		choose: 'Choisir une actualité',
		slug: 'Identifiant (minuscules et tirets)',
		category: 'Catégorie',
		language: 'Langue de traduction',
		title: 'Titre',
		content: 'Contenu',
		published: 'Publiée ou programmée',
		draft: 'Brouillon',
		save: 'Enregistrer la traduction',
		preview: 'Aperçu',
		publish: 'Publier ou programmer',
		publishAt: 'Date et heure locales (facultatif)',
		saved: 'Modifications enregistrées.',
		failed: 'L’opération a échoué. Vérifiez les données et réessayez.',
		conflict: 'L’article a changé ou l’action est indisponible. Vérifiez la version actuelle.',
		limited: 'Trop de tentatives. Réessayez dans quelques minutes.'
	},
	DE: {
		editor: 'Nachrichten bearbeiten',
		create: 'Entwurf erstellen',
		refresh: 'Liste aktualisieren',
		article: 'Nachricht',
		choose: 'Nachricht auswählen',
		slug: 'Kennung (Kleinbuchstaben und Bindestriche)',
		category: 'Kategorie',
		language: 'Sprache der Übersetzung',
		title: 'Titel',
		content: 'Inhalt',
		published: 'Veröffentlicht oder geplant',
		draft: 'Entwurf',
		save: 'Übersetzung speichern',
		preview: 'Vorschau',
		publish: 'Veröffentlichen oder planen',
		publishAt: 'Lokales Datum und Uhrzeit (optional)',
		saved: 'Änderungen gespeichert.',
		failed: 'Der Vorgang ist fehlgeschlagen. Prüfe die Eingaben und versuche es erneut.',
		conflict: 'Der Beitrag wurde geändert oder die Aktion ist nicht verfügbar. Prüfe die aktuelle Version.',
		limited: 'Zu viele Versuche. Versuche es in ein paar Minuten erneut.'
	}
};
const languages = ['ES', 'EN', 'FR', 'DE'] as const;
type Language = (typeof languages)[number];
const categories = ['announcement', 'update', 'maintenance', 'event', 'compensation', 'notice'];
type Summary = {
	id: number;
	slug: string;
	revision: number;
	isPublished: boolean;
	category: string;
	listTitle?: string;
};
type Article = Summary & {
	translations: { lang: Language; title: string; content: string }[];
	poll: { endAt: string; editable: boolean; options: Partial<Record<Language, string>>[] } | null;
	hasImage?: boolean;
};
const emit = defineEmits<{ updated: [] }>();
const { t, locale } = useI18n();
const editor = '/news/editor';
const words = computed(() => labels[locale.value.toUpperCase() as Language] ?? labels.EN);
const allowed = ref(false);
const open = ref(false);
const busy = ref(false);
const saved = ref(false);
const error = ref('');
const articles = ref<Summary[]>([]);
const hasMore = ref(false);
const selected = ref<Article>();
const creating = ref(false);
const slug = ref('');
const category = ref('announcement');
const language = ref<Language>('ES');
const title = ref('');
const content = ref('');
const publishAt = ref('');
const preview = ref(false);
const blocks = computed(() => parseOfficialNewsContent(content.value));

onMounted(async () => {
	try {
		const grants = await api.get<{ allowed: boolean }>(editor + '/access', {
			silent: true,
			skipAuthRedirect: true
		});
		allowed.value = grants.allowed;
	} catch {
		allowed.value = false;
	}
});

async function run(operation: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	saved.value = false;
	error.value = '';
	try {
		await operation();
	} catch (cause) {
		const status = isAxiosError(cause) ? cause.response?.status : undefined;
		error.value = status === 429 ? words.value.limited : status === 409 ? words.value.conflict : words.value.failed;
	} finally {
		busy.value = false;
	}
}

function toggle() {
	open.value = !open.value;
	if (open.value) void run(() => loadList());
}
async function loadList(append = false) {
	const last = append ? articles.value.at(-1)?.id : undefined;
	const batch = await api.get<Summary[]>(editor + '/articles', {
		params: { before: last, lang: locale.value.toUpperCase() }
	});
	hasMore.value = batch.length === 30;
	articles.value = append ? [...articles.value, ...batch] : batch;
}
function fillTranslation() {
	const translation = selected.value?.translations.find(item => item.lang === language.value);
	title.value = translation?.title ?? '';
	content.value = translation?.content ?? '';
}
async function loadArticle(id: number) {
	selected.value = await api.get<Article>(editor + '/articles/' + id);
	creating.value = false;
	fillTranslation();
}
function choose(event: Event) {
	const id = Number((event.target as HTMLSelectElement).value);
	creating.value = false;
	preview.value = false;
	publishAt.value = '';
	if (id) void run(() => loadArticle(id));
	else selected.value = undefined;
}
function newDraft() {
	selected.value = undefined;
	creating.value = true;
	slug.value = '';
	preview.value = false;
	publishAt.value = '';
}
async function change(change: Record<string, string | number | Partial<Record<Language, string>>[]>) {
	const result = await api.post<{ id: number }>(editor + '/command', { change });
	emit('updated');
	await loadList();
	await loadArticle(result.id);
	saved.value = true;
}
function create() {
	return run(() => change({ action: 'create', slug: slug.value, category: category.value }));
}
function saveTranslation() {
	const article = selected.value;
	if (!article) return;
	return run(() =>
		change({
			action: 'translation',
			id: article.id,
			revision: article.revision,
			lang: language.value,
			title: title.value,
			content: content.value
		})
	);
}
function publish() {
	const article = selected.value;
	if (!article) return;
	return run(() =>
		change({
			action: 'publish',
			id: article.id,
			revision: article.revision,
			...(publishAt.value ? { at: new Date(publishAt.value).toISOString() } : {})
		})
	);
}
function savePoll(poll: { endAt: string; options: Partial<Record<Language, string>>[] }) {
	const article = selected.value;
	if (!article) return;
	return run(() => change({ action: 'poll', id: article.id, revision: article.revision, ...poll }));
}
function saveImage(image: File) {
	const article = selected.value;
	if (!article) return;
	const data = new FormData();
	data.append('image', image);
	return run(async () => {
		const result = await api.put<{ revision: number }>(editor + '/articles/' + article.id + '/image', data, {
			params: { revision: article.revision }
		});
		selected.value = { ...article, revision: result.revision, hasImage: true };
		saved.value = true;
		emit('updated');
	});
}
</script>

<style scoped>
.game-editor {
	width: 100%;
	min-width: 0;
}
.game-editor button {
	max-width: 100%;
	white-space: normal;
}
.editor-fields {
	display: grid;
	gap: 0.6rem;
	min-width: 0;
}
.game-editor > .editor-fields {
	margin-top: 0.5rem;
	padding: 0.75rem;
	background: #673719;
	border: 1px solid #b17b42;
}
.editor-fields p {
	margin: 0;
}
.editor-fields label {
	display: grid;
	gap: 0.25rem;
}
.editor-fields input,
.editor-fields select,
.editor-fields textarea {
	width: 100%;
	min-width: 0;
	box-sizing: border-box;
}
.editor-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 0.45rem;
}
.editor-preview {
	padding: 0.6rem;
	border: 1px solid #b17b42;
	overflow-wrap: anywhere;
}
</style>
