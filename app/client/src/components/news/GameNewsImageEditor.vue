<template>
	<fieldset class="news-image-editor">
		<legend>{{ words.image }}</legend>
		<img v-if="preview || storedImage" class="news-image-editor__preview" :src="preview || storedImage" alt="" />
		<label>
			{{ storedImage ? words.replace : words.choose }}
			<input
				type="file"
				accept="image/png,image/jpeg,image/webp"
				aria-describedby="game-news-image-formats"
				:disabled="busy"
				@change="selectImage"
			/>
		</label>
		<small id="game-news-image-formats">{{ words.formats }}</small>
		<p v-if="invalid" role="alert">{{ words.invalid }}</p>
		<button v-if="selectedFile" type="button" :disabled="busy" @click="emit('save', selectedFile)">
			{{ words.save }}
		</button>
	</fieldset>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';

defineProps<{ storedImage?: string; busy: boolean }>();
const emit = defineEmits<{ save: [file: File] }>();
const { locale } = useI18n();
const labels = {
	ES: {
		image: 'Miniatura de la noticia',
		choose: 'Elegir imagen',
		replace: 'Cambiar miniatura',
		save: 'Guardar miniatura',
		formats: 'PNG, JPEG o WebP. Máximo 1 MB.',
		invalid: 'Elige un archivo PNG, JPEG o WebP de hasta 1 MB.'
	},
	EN: {
		image: 'Article thumbnail',
		choose: 'Choose image',
		replace: 'Replace thumbnail',
		save: 'Save thumbnail',
		formats: 'PNG, JPEG or WebP. Up to 1 MB.',
		invalid: 'Choose a PNG, JPEG or WebP file of up to 1 MB.'
	},
	FR: {
		image: 'Vignette de l’actualité',
		choose: 'Choisir une image',
		replace: 'Remplacer la vignette',
		save: 'Enregistrer la vignette',
		formats: 'PNG, JPEG ou WebP. 1 Mo maximum.',
		invalid: 'Choisissez un fichier PNG, JPEG ou WebP de 1 Mo maximum.'
	},
	DE: {
		image: 'Vorschaubild der Nachricht',
		choose: 'Bild auswählen',
		replace: 'Vorschaubild ersetzen',
		save: 'Vorschaubild speichern',
		formats: 'PNG, JPEG oder WebP. Bis zu 1 MB.',
		invalid: 'Wähle eine PNG-, JPEG- oder WebP-Datei bis 1 MB.'
	}
};
const words = computed(() => labels[locale.value.toUpperCase() as keyof typeof labels] ?? labels.EN);
const selectedFile = ref<File>();
const preview = ref('');
const invalid = ref(false);
const acceptedTypes = ['image/png', 'image/jpeg', 'image/webp'];

function selectImage(event: Event) {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	if (preview.value) URL.revokeObjectURL(preview.value);
	preview.value = '';
	selectedFile.value = undefined;
	invalid.value =
		!!file && (file.size === 0 || file.size > 1_000_000 || (file.type !== '' && !acceptedTypes.includes(file.type)));
	if (!file || invalid.value) return;
	selectedFile.value = file;
	preview.value = URL.createObjectURL(file);
}

onBeforeUnmount(() => {
	if (preview.value) URL.revokeObjectURL(preview.value);
});
</script>

<style scoped>
.news-image-editor {
	display: grid;
	gap: 0.5rem;
	min-width: 0;
	padding: 0.55rem;
	border: 1px solid #b17b42;
}
.news-image-editor label {
	display: grid;
	gap: 0.2rem;
}
.news-image-editor__preview {
	display: block;
	max-width: 100%;
	width: 80px;
	height: 80px;
	border: 1px solid #b17b42;
	background: #63351e;
	object-fit: contain;
}
</style>
