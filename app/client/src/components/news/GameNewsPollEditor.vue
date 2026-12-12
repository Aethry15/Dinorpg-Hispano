<template>
	<p v-if="poll && !poll.editable">{{ words.locked }}</p>
	<details v-else class="poll-editor" :open="!!poll">
		<summary>{{ poll ? words.edit : words.add }}</summary>
		<form class="poll-form" @submit.prevent="save">
			<label>{{ words.close }} <input v-model="endAt" type="datetime-local" required :disabled="busy" /></label>
			<p>{{ words.help }}</p>
			<label class="poll-language"
				>{{ words.language }}
				<select v-model="language" :disabled="busy">
					<option v-for="lang in languages" :key="lang">{{ lang }}</option>
				</select></label
			>
			<fieldset v-for="(option, index) in options" :key="index" class="poll-option">
				<legend>{{ words.option }} {{ index + 1 }}</legend>
				<input
					v-model.trim="option[language]"
					type="text"
					maxlength="255"
					:disabled="busy"
					:aria-label="`${words.option} ${index + 1} (${language})`"
				/>
				<button v-if="options.length > 2" type="button" :disabled="busy" @click="options.splice(index, 1)">
					{{ words.remove }}
				</button>
			</fieldset>
			<p v-if="invalid" role="alert">{{ words.invalid }}</p>
			<div class="poll-actions">
				<button v-if="options.length < 12" type="button" :disabled="busy" @click="options.push({})">
					{{ words.addOption }}
				</button>
				<button type="submit" :disabled="busy">{{ words.save }}</button>
			</div>
		</form>
	</details>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const languages = ['ES', 'EN', 'FR', 'DE'] as const;
type Language = (typeof languages)[number];
type Option = Partial<Record<Language, string>>;
const props = defineProps<{ poll: { endAt: string; editable: boolean; options: Option[] } | null; busy: boolean }>();
const emit = defineEmits<{ save: [poll: { endAt: string; options: Option[] }] }>();
const { locale } = useI18n();
const currentLanguage = computed(() => locale.value.toUpperCase() as Language);
const labels = {
	ES: {
		add: 'Añadir encuesta',
		edit: 'Editar encuesta',
		close: 'Fecha y hora local de cierre',
		language: 'Idioma de las opciones',
		help: 'Escribe la pregunta en la noticia. Completa todas las opciones de cada idioma que quieras usar.',
		option: 'Opción',
		remove: 'Quitar',
		addOption: 'Añadir opción',
		save: 'Guardar encuesta',
		invalid: 'Elige una fecha futura y completa todas las opciones en al menos un idioma.',
		locked: 'Esta noticia ya tiene una encuesta guardada.'
	},
	EN: {
		add: 'Add poll',
		edit: 'Edit poll',
		close: 'Local closing date and time',
		language: 'Option language',
		help: 'Put the question in the article. Fill in every option in each language you want to use.',
		option: 'Option',
		remove: 'Remove',
		addOption: 'Add option',
		save: 'Save poll',
		invalid: 'Choose a future date and complete every option in at least one language.',
		locked: 'This article already has a saved poll.'
	},
	FR: {
		add: 'Ajouter un sondage',
		edit: 'Modifier le sondage',
		close: 'Date et heure locales de clôture',
		language: 'Langue des options',
		help: 'Écrivez la question dans l’actualité et complétez toutes les options dans chaque langue utilisée.',
		option: 'Option',
		remove: 'Retirer',
		addOption: 'Ajouter une option',
		save: 'Enregistrer le sondage',
		invalid: 'Choisissez une date future et complétez toutes les options dans au moins une langue.',
		locked: 'Cette actualité comporte déjà un sondage enregistré.'
	},
	DE: {
		add: 'Umfrage hinzufügen',
		edit: 'Umfrage bearbeiten',
		close: 'Lokales Datum und Uhrzeit des Endes',
		language: 'Sprache der Antwortmöglichkeiten',
		help: 'Schreibe die Frage in die Nachricht. Vervollständige alle Antworten für jede gewünschte Sprache.',
		option: 'Antwort',
		remove: 'Entfernen',
		addOption: 'Antwort hinzufügen',
		save: 'Umfrage speichern',
		invalid: 'Wähle einen zukünftigen Termin und vervollständige alle Antworten in mindestens einer Sprache.',
		locked: 'Für diese Nachricht wurde bereits eine Umfrage gespeichert.'
	}
};
const words = computed(() => labels[currentLanguage.value] ?? labels.EN);
const options = ref<Option[]>(props.poll?.options.map(option => ({ ...option })) ?? [{}, {}]);
const language = ref<Language>(languages.includes(currentLanguage.value) ? currentLanguage.value : 'ES');
const existingDate = props.poll ? new Date(props.poll.endAt) : undefined;
const endAt = ref(
	existingDate
		? new Date(existingDate.getTime() - existingDate.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
		: ''
);
const invalid = ref(false);

function save() {
	const deadline = new Date(endAt.value);
	const filled = languages.map(lang => options.value.filter(option => option[lang]?.trim()).length);
	invalid.value =
		!(deadline.getTime() > Date.now()) ||
		!filled.some(count => count > 0) ||
		filled.some(count => count !== 0 && count !== options.value.length);
	if (invalid.value) return;
	const translations = options.value.map(option =>
		Object.fromEntries(languages.filter(lang => option[lang]?.trim()).map(lang => [lang, option[lang]!.trim()]))
	);
	emit('save', { endAt: deadline.toISOString(), options: translations });
}
</script>

<style scoped>
.poll-editor {
	padding: 0.55rem;
	border: 1px solid #b17b42;
}
.poll-editor summary {
	cursor: pointer;
}
.poll-form {
	display: grid;
	gap: 0.55rem;
	margin-top: 0.55rem;
}
.poll-form label {
	display: grid;
	gap: 0.2rem;
}
.poll-option,
.poll-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 0.4rem;
	min-width: 0;
}
.poll-option input {
	flex: 1 1 12rem;
	min-width: 0;
}
</style>
