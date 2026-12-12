<template>
	<div class="demon-shop-page">
		<TitleHeader :title="$t('action.name.demon_shop')" :header="$t('action.name.demon_shop')" />
		<section v-if="inventory" class="demon-shop">
			<header>
				<p>{{ $t('demonShop.description') }}</p>
				<p class="balance">
					<img :src="ticketIcon" alt="" width="24" height="24" />
					<strong>{{ $t('demonShop.tickets', { count: $n(inventory.tickets) }) }}</strong>
				</p>
			</header>
			<p v-if="error" role="alert">{{ $t(error) }}</p>
			<p v-if="invokedId !== null" role="status">
				{{ $t('demonShop.success') }}
				<RouterLink v-if="store.getDinoz(invokedId)" :to="{ name: 'DinozPage', params: { id: invokedId } }">
					{{ $t('demonShop.openDino') }}
				</RouterLink>
			</p>
			<ul class="offers">
				<li v-for="offer in inventory.offers" :key="offer.id" class="offer-row">
					<div class="offer-portrait">
						<DinozAnimation :display="offer.display" :life="1" />
					</div>
					<div class="offer-details">
						<h2>
							{{ $t(`race.name.${raceList[offer.raceId].name}`) }}
							<span class="offer-level">{{ $t('demonShop.level', { level: offer.level }) }}</span>
						</h2>
						<Elements v-bind="offer.elements" />
					</div>
					<div class="offer-buy">
						<span class="price">
							<img :src="ticketIcon" alt="" width="18" height="18" />
							{{ $t('demonShop.tickets', { count: $n(offer.price) }) }}
						</span>
						<DZButton
							v-if="offer.skillIds.length"
							size="small"
							:aria-expanded="expandedOfferId === offer.id"
							:aria-controls="`demon-details-${offer.id}`"
							@click="expandedOfferId = expandedOfferId === offer.id ? null : offer.id"
						>
							{{ $t(expandedOfferId === offer.id ? 'demonShop.hideDetails' : 'demonShop.details') }}
						</DZButton>
						<span v-if="offer.invoked">{{ $t('demonShop.invoked') }}</span>
						<DZButton v-else size="small" :disabled="busy || inventory.tickets < offer.price" @click="buy(offer)">
							{{ $t('demonShop.invoke') }}
						</DZButton>
					</div>
					<div
						:id="`demon-details-${offer.id}`"
						v-show="expandedOfferId === offer.id"
						class="offer-skill-details"
					>
						<DZTable class="demon-skills-table" :aria-label="$t('demonShop.attacks')">
							<tr>
								<th scope="col">{{ $t('dinozPage.details.th.comp') }}</th>
								<th scope="col" class="skill-type">{{ $t('common.type') }}</th>
							</tr>
							<tr v-for="skill in getOfferSkills(offer)" :key="skill.id">
								<td>
									<details>
										<summary class="skill-label">
											<img
												v-for="element in skill.element"
												:key="element"
												:src="getImgURL('elements', `elem_${ElementNames[element]}`)"
												alt=""
												width="20"
												height="20"
											/>
											{{ $t(`skill.name.${skill.name}`) }}
										</summary>
										<p class="skill-description" v-html="formatText($t(`skill.description.${skill.name}`))" />
									</details>
								</td>
								<td class="skill-type" :title="$t(`dinozPage.details.type.name.${skill.type}`)">
									{{ skill.type }}
								</td>
							</tr>
						</DZTable>
					</div>
				</li>
			</ul>
		</section>
		<p v-else-if="error" role="alert">{{ $t(error) }}</p>
	</div>
</template>

<script setup lang="ts">
import { raceList } from '@dinorpg/core/models/dinoz/raceList.js';
import { ElementNames, ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { skillList, type Skill } from '@dinorpg/core/models/skills/skillList.js';
import type { DemonShopInventory, DemonShopOffer } from '@dinorpg/core/models/shop/demonShop.js';
import { isAxiosError } from 'axios';
import { defineAsyncComponent, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';

import ticketIcon from '../assets/item/item_demon_ticket.webp';
import Elements from '../components/dinoz/Elements.vue';
import DZButton from '../components/utils/DZButton.vue';
import DZTable from '../components/utils/DZTable.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import { ShopService } from '../services/shop.service.js';
import { dinozStore } from '../store/dinozStore.js';
import { confirm } from '../utils/confirmPlugin.js';
import { formatText } from '../utils/formatText.js';
import { getImgURL } from '../utils/getImgURL.js';

const DinozAnimation = defineAsyncComponent(() => import('../components/dinoz/DinozAnimation.vue'));
const route = useRoute();
const store = dinozStore();
const { t } = useI18n();
const inventory = ref<DemonShopInventory>();
const expandedOfferId = ref<number | null>(null);
const invokedId = ref<number | null>(null);
const busy = ref(false);
const error = ref('');

function getOfferSkills(offer: DemonShopOffer) {
	return offer.skillIds.map(id => skillList[id as Skill]).sort(
		(first, second) => Number(first.element.includes(ElementType.VOID)) - Number(second.element.includes(ElementType.VOID))
	);
}

function showError(cause: unknown) {
	const code = isAxiosError<{ code?: string }>(cause) ? cause.response?.data?.code : undefined;
	switch (code) {
		case 'demonShop.unavailable':
		case 'demonShop.offerExpired':
		case 'demonShop.insufficientTickets':
			error.value = code;
			break;
		case 'tooManyActiveDinoz':
			error.value = 'demonShop.capacity';
			break;
		default:
			error.value = 'demonShop.loadFailed';
	}
}

async function load(id: number) {
	try {
		const current = await ShopService.getDemonShop(id);
		if (Number(route.params.id) === id) inventory.value = current;
	} catch (cause) {
		if (Number(route.params.id) === id) showError(cause);
	}
}

async function buy(offer: DemonShopOffer) {
	if (busy.value) return;
	const id = Number(route.params.id);
	busy.value = true;
	error.value = '';
	invokedId.value = null;
	try {
		const accepted = await confirm({
			message: t('demonShop.confirm', { count: offer.price }),
			header: t('action.name.demon_shop'),
			acceptLabel: t('popup.accept'),
			rejectLabel: t('popup.reject')
		});
		if (!accepted || Number(route.params.id) !== id) return;
		const result = await ShopService.invokeDemon(id, offer.id);
		if (Number(route.params.id) !== id) return;
		invokedId.value = result.dinozId;
		if (inventory.value) {
			offer.invoked = true;
			inventory.value.tickets -= offer.price;
		}
		await Promise.allSettled([load(id), store.refreshDinozMenu(undefined, { force: true })]);
	} catch (cause) {
		if (cause === false || Number(route.params.id) !== id) return;
		showError(cause);
		await load(id);
	} finally {
		busy.value = false;
	}
}

watch(
	() => route.params.id,
	id => {
		inventory.value = undefined;
		expandedOfferId.value = null;
		invokedId.value = null;
		error.value = '';
		if (id) void load(Number(id));
	},
	{ immediate: true }
);
</script>

<style scoped>
.demon-shop header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: 0.5rem 1rem;
	margin-bottom: 0.75rem;
}
.balance,
.price {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 0.35rem;
}
.balance img,
.price img {
	object-fit: contain;
	image-rendering: pixelated;
}
.offers {
	display: flex;
	flex-direction: column;
	gap: 0.6rem;
	padding: 0;
	list-style: none;
}
.offer-row {
	display: grid;
	grid-template-columns: 7rem minmax(0, 1fr) 9rem;
	align-items: center;
	gap: 0.65rem;
	padding: 0.55rem;
	border: 1px solid #9a572c;
	background: #edc387;
	color: #713516;
}
.offer-portrait img {
	display: block;
	width: 100%;
	height: auto;
}
.offer-details h2 {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: 0.25rem 0.65rem;
	margin: 0 0 0.3rem;
	font-size: 1rem;
	line-height: 1.2;
}
.offer-level {
	font-size: 0.85rem;
}
.offer-details :deep(.element) {
	justify-content: flex-start;
}
.offer-buy {
	display: grid;
	justify-items: center;
	gap: 0.35rem;
	text-align: center;
}
.offer-skill-details {
	grid-column: 1 / -1;
	overflow-wrap: anywhere;
}
.demon-skills-table {
	width: 100%;
	margin: 0;
	border: 1px solid #bc683c;
	border-collapse: collapse;
}
.demon-skills-table .skill-type {
	width: 3rem;
	text-align: center;
	white-space: nowrap;
}
.demon-skills-table td.skill-type {
	color: #a5512d;
	font-weight: bold;
}
.skill-label {
	display: flex;
	align-items: center;
	gap: 0.3rem;
	padding-left: 0.55rem;
	list-style: none;
	cursor: pointer;
}
.skill-label::-webkit-details-marker {
	display: none;
}
.skill-label img {
	flex: none;
}
.skill-description {
	margin: 0.3rem 0.55rem;
}
@media (max-width: 540px) {
	.offer-row {
		grid-template-columns: 4.75rem minmax(0, 1fr);
	}
	.offer-buy {
		grid-column: 2;
		justify-items: start;
		text-align: start;
	}
}
</style>
