import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import type { RouteRecord } from '@dinorpg/core/models/router/router.js';
import type { UserData } from '@dinorpg/core/models/user/userData.js';
import { createRouter, createWebHistory } from 'vue-router';

import HomePage from '../pages/HomePage.vue';
import { UserService } from '../services/user.service.js';
import { dinozStore } from '../store/dinozStore';
import { userStore } from '../store/userStore';
import { gameConfigStore } from '../store/gameConfigStore';
import { clearClientSession, isLogoutSessionInProgress } from '../utils/clearSession';
import { hasFightReceiptFragment, withoutFightReceiptFragment } from '../utils/fightReceiptLocation.js';
import { is_granted } from '../utils/permission';
import { isMobileViewport, requireOwnedDinozByParam } from './helper';

// Only the home page, where every guest lands, ships with the startup bundle. Each other page
// is its own chunk, downloaded the first time its route is visited.
const AccountPage = () => import('../pages/AccountPage.vue');
const AdminClanPage = () => import('../pages/Admin/AdminClanPage.vue');
const AdminDinozPage = () => import('../pages/Admin/AdminDinozPage.vue');
const AdminEventPage = () => import('../pages/Admin/AdminEventPage.vue');
const AdminForcebrutPage = () => import('../pages/Admin/AdminForcebrutPage.vue');
const AdminJobsPage = () => import('../pages/Admin/AdminJobsPage.vue');
const AdminLogsPage = () => import('../pages/Admin/AdminLogsPage.vue');
const AdminMaintenancePage = () => import('../pages/Admin/AdminMaintenancePage.vue');
const AdminMonsterHuntPage = () => import('../pages/Admin/AdminMonsterHuntPage.vue');
const AdminNewsEditPage = () => import('../pages/Admin/AdminNewsEditPage.vue');
const AdminNewsPage = () => import('../pages/Admin/AdminNewsPage.vue');
const AdminPage = () => import('../pages/Admin/AdminPage.vue');
const AdminReportsPage = () => import('../pages/Admin/AdminReportsPage.vue');
const AdminRoadmapPage = () => import('../pages/Admin/AdminRoadmapPage.vue');
const AdminSecretsPage = () => import('../pages/Admin/AdminSecretsPage.vue');
const AdminTournamentPage = () => import('../pages/Admin/AdminTournamentPage.vue');
const AdminUserPage = () => import('../pages/Admin/AdminUserPage.vue');
const StaffQaPage = () => import('../pages/Admin/StaffQaPage.vue');
const BankPage = () => import('../pages/BankPage.vue');
const BetaPoliciesPage = () => import('../pages/BetaPoliciesPage.vue');
const ClanList = () => import('../pages/Clan/ClanList.vue');
const createClan = () => import('../pages/Clan/CreateClan.vue');
const DialogPage = () => import('../pages/DialogPage.vue');
const DinozPage = () => import('../pages/DinozPage.vue');
const DojoPage = () => import('../pages/DojoPage.vue');
const FAQPage = () => import('../pages/FAQPage.vue');
const FightPage = () => import('../pages/FightPage.vue');
const FightReceiptPage = () => import('../pages/FightReceiptPage.vue');
const ForcebrutPage = () => import('../pages/ForcebrutPage.vue');
const GatherPage = () => import('../pages/GatherPage.vue');
const HelpPage = () => import('../pages/HelpPage.vue');
const Ingredients = () => import('../pages/Ingredients.vue');
const Inventory = () => import('../pages/Inventory.vue');
const LegalNoticePage = () => import('../pages/LegalNoticePage.vue');
const LevelUpPage = () => import('../pages/LevelUpPage.vue');
const MainPage = () => import('../pages/MainPage.vue');
const MaintenancePage = () => import('../pages/MaintenancePage.vue');
const ManageDinoz = () => import('../pages/ManageDinoz.vue');
const MarketPage = () => import('../pages/MarketPage.vue');
const MissionsPage = () => import('../pages/MissionsPage.vue');
const ModerationPage = () => import('../pages/Moderation/ModerationPage.vue');
const NewsPage = () => import('../pages/NewsPage.vue');
const PmiMissionOverviewPage = () => import('../pages/PmiMissionOverviewPage.vue');
const RankingPage = () => import('../pages/RankingPage.vue');
const RulesPage = () => import('../pages/RulesPage.vue');
const ShopDinoz = () => import('../pages/ShopDinoz.vue');
const ShopItems = () => import('../pages/ShopItems.vue');
const ShopItinerant = () => import('../pages/ShopItinerant.vue');
const SkillTreesPage = () => import('../pages/SkillTreesPage.vue');
const TrainingCenterPage = () => import('../pages/TrainingCenterPage.vue');

const routes: RouteRecord[] = [
	{
		path: '/',
		name: 'HomePage',
		component: HomePage,
		meta: { public: true }
	},
	{
		path: '/',
		name: 'MainPage',
		component: MainPage,
		meta: { auth: true },
		children: [
			{
				path: '/news',
				name: 'NewsPage',
				component: import.meta.env.VITE_OFFICIAL_PRODUCTION ? () => import('../pages/OfficialNewsPage.vue') : NewsPage,
				meta: { public: true, showLeftPanel: false }
			},
			{
				path: '/maintenance',
				name: 'MaintenancePage',
				component: MaintenancePage,
				meta: { public: true, showLeftPanel: false, rulesExempt: true }
			},
			{
				path: '/rules',
				name: 'RulesPage',
				component: RulesPage,
				meta: {
					public: true,
					showLeftPanel: false,
					rulesExempt: true
				}
			},
			{
				path: '/legal-notices',
				name: 'LegalNoticesPage',
				component: import.meta.env.VITE_OFFICIAL_PRODUCTION || import.meta.env.VITE_PUBLIC_BETA ? BetaPoliciesPage : LegalNoticePage,
				meta: {
					public: true,
					showLeftPanel: false,
					rulesExempt: true
				}
			},
			// ⭐️ PAGE COMPTE (mon compte)
			{
				path: '/user',
				name: 'MyAccount',
				component: AccountPage,
				meta: { auth: true }
			},
			// ⭐️ PAGE PROFIL PUBLIC (autre joueur)
			{
				path: '/user/settings',
				name: 'AccountSettings',
				component: () => import('../pages/AccountSettingsPage.vue'),
				meta: { auth: true }
			},
			{
				path: '/user/:id',
				name: 'UserAccount',
				component: AccountPage,
				meta: { auth: true, showLeftPanel: false }
			},
			{
				path: '/inventory',
				name: 'MyInventory',
				component: Inventory,
				meta: { auth: true }
			},
			{
				path: '/ingredients',
				name: 'MyIngredients',
				component: Ingredients,
				meta: { auth: true }
			},
			{
				path: '/dinoz/:id/dungeon',
				name: 'DungeonPage',
				// Lazy: this page is the only one that needs PixiJS 8.
				component: () => import('../pages/DungeonPage.vue'),
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/dinoz/:id',
				name: 'DinozPage',
				component: DinozPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/level/:id',
				name: 'Leveling',
				component: LevelUpPage,
				props: route => ({
					id: route.params.id
				})
			},
			{
				path: '/fight/receipt',
				name: 'FightReceiptPage',
				component: FightReceiptPage,
				meta: { auth: true }
			},
			{
				path: '/fight/:dinozId',
				name: 'FightPage',
				component: FightPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('dinozId')
			},
			{
				path: '/gather/grid/:type/:dinozId',
				name: 'Gather',
				component: GatherPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('dinozId')
			},
			{
				path: '/dinoz/:id/dialog/:dialogId',
				name: 'DialogPage',
				component: DialogPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/missions',
				name: 'PmiMissionOverview',
				component: PmiMissionOverviewPage,
				meta: { auth: true }
			},
			{
				path: '/missions/:id',
				name: 'PmiMissionDetail',
				component: PmiMissionOverviewPage,
				meta: { auth: true }
			},
			{
				path: '/dinoz/:id/missions/:group',
				name: 'DinozMissions',
				component: MissionsPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/dinoz/:id/training-center',
				name: 'TrainingCenterPage',
				component: TrainingCenterPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/dinoz/:id/forcebrut',
				name: 'ForcebrutPage',
				component: ForcebrutPage,
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/manage-dinoz',
				name: 'ManageDinoz',
				component: ManageDinoz,
				meta: { auth: true }
			},
			{
				path: '/ranking',
				name: 'Ranking',
				component: RankingPage,
				meta: { public: true, showLeftPanel: false },
				children: [
					{
						path: 'player/:pageLoaded',
						name: 'RankingPlayers',
						component: () => import('../components/rankings/PlayerRanking.vue'),
						props: route => ({
							sort: 'classic',
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'average/:pageLoaded',
						name: 'RankingAverage',
						component: () => import('../components/rankings/PlayerRanking.vue'),
						props: route => ({
							sort: 'average',
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'completion/:pageLoaded',
						name: 'RankingCompletion',
						component: () => import('../components/rankings/CompletionRanking.vue'),
						props: route => ({
							sort: 'completion',
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'clans/:pageLoaded',
						name: 'RankingClans',
						component: () => import('../components/rankings/ClanRanking.vue'),
						props: route => ({
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'treasure/:pageLoaded',
						name: 'RankingTreasure',
						component: () => import('../components/rankings/ClanTreasureRanking.vue'),
						props: route => ({
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'event/players/:eventId/:pageLoaded',
						name: 'RankingEventPlayers',
						component: () => import('../components/rankings/EventPlayersRanking.vue'),
						props: route => ({
							eventId: route.params.eventId,
							pageLoaded: Number(route.params.pageLoaded),
							edition: route.query.edition ? Number(route.query.edition) : undefined
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'event/clans/:eventId/:pageLoaded',
						name: 'RankingEventClans',
						component: () => import('../components/rankings/EventClansRanking.vue'),
						props: route => ({
							eventId: route.params.eventId,
							pageLoaded: Number(route.params.pageLoaded),
							edition: route.query.edition ? Number(route.query.edition) : undefined
						}),
						meta: { public: true, showLeftPanel: false }
					},
					{
						path: 'monster-hunt/:pageLoaded',
						name: 'RankingMonsterHunt',
						component: () => import('../components/rankings/MonsterHuntRanking.vue'),
						props: route => ({
							pageLoaded: Number(route.params.pageLoaded)
						}),
						meta: {
							public: true,
							showLeftPanel: false
						}
					}
				]
			},
			{
				path: '/skills',
				name: 'SkillTreesPage',
				component: SkillTreesPage,
				meta: { auth: true },
				beforeEnter: () => {
					const user = userStore();
					if (!user.rewards.includes(Reward.PAC)) {
						return { name: 'NewsPage' };
					}
				}
			},
			{
				path: 'shop/dinoz',
				name: 'ShopDinoz',
				component: ShopDinoz,
				meta: { auth: true }
			},
			{
				path: '/shop/demon/:id',
				name: 'DemonShop',
				component: () => import('../pages/DemonShop.vue'),
				meta: { auth: true },
				beforeEnter: requireOwnedDinozByParam('id')
			},
			{
				path: '/shop/:name',
				name: 'ShopItems',
				component: ShopItems,
				meta: { auth: true }
			},
			{
				path: '/itinerantshop/:itinerantId',
				name: 'ItinerantShopPage',
				component: ShopItinerant,
				meta: { auth: true }
			},
			{
				path: '/bank',
				name: 'BankOfDinoland',
				component: BankPage,
				meta: { auth: true }
			},
			{
				path: '/market/:tab?',
				name: 'MarketPage',
				component: MarketPage,
				meta: { auth: true }
			},
			{
				path: '/clan/:id',
				name: 'clan',
				component: () => import('../pages/Clan/Clan.vue'),
				meta: { auth: true },
				children: [
					{
						path: '',
						name: 'Clan',
						component: () => import('../components/clan/ClanPages.vue'),
						meta: { auth: true }
					},
					{
						path: 'page',
						name: 'ClanPages',
						component: () => import('../components/clan/ClanPages.vue'),
						meta: { auth: true },
						children: [
							{
								path: '',
								name: 'ClanHomePage',
								component: () => import('../components/clan/ClanPage.vue'),
								meta: { auth: true }
							},
							{
								path: ':pageId',
								name: 'ClanPage',
								component: () => import('../components/clan/ClanPage.vue'),
								meta: { auth: true }
							}
						]
					},
					{
						path: 'createPage',
						name: 'ClanCreatePage',
						component: () => import('../components/clan/ClanCreatePage.vue'),
						meta: { auth: true }
					},
					{
						path: 'editPage/:pageId',
						name: 'ClanEditPage',
						component: () => import('../components/clan/ClanCreatePage.vue'),
						meta: { auth: true }
					},
					{
						path: 'members',
						name: 'ClanMembers',
						component: () => import('../components/clan/ClanMembers.vue'),
						meta: { auth: true }
					},
					{
						path: 'championship',
						name: 'ClanChampionship',
						beforeEnter: to =>
							gameConfigStore().clanChampionshipEnabled ||
							{ name: 'ClanMembers', params: { id: to.params.id } },
						component: () => import('../components/clan/ClanChampionship.vue'),
						meta: { auth: true }
					},
					{
						path: 'member/:memberId',
						name: 'ClanMemberEdit',
						component: () => import('../components/clan/ClanMemberEdit.vue'),
						meta: { auth: true }
					},
					{
						path: 'treasure',
						name: 'ClanTreasure',
						component: () => import('../components/clan/ClanTreasure.vue'),
						meta: { auth: true }
					},
					{
						path: 'discussion',
						name: 'ClanDiscussion',
						component: () => import('../components/clan/ClanDiscussion.vue'),
						meta: { auth: true }
					},
					{
						path: 'history',
						name: 'ClanHistory',
						component: () => import('../components/clan/ClanHistory.vue'),
						meta: { auth: true }
					},
					{
						path: 'parameters',
						name: 'ClanParameters',
						component: () => import('../components/clan/ClanParameters.vue'),
						meta: { auth: true }
					}
				]
			},
			{
				path: '/clan-battle/:id',
				name: 'ClanBattle',
				beforeEnter: () => gameConfigStore().clanChampionshipEnabled || { name: 'clansList' },
				component: () => import('../pages/Clan/ClanBattlePage.vue'),
				meta: { auth: true }
			},
			{
				path: '/createclan',
				name: 'CreateClan',
				component: createClan,
				meta: { auth: true }
			},
			{
				path: '/clans',
				name: 'clansList',
				component: ClanList,
				meta: { auth: true }
			},
			{
				path: '/devourer/share/:archive',
				name: 'DevourerShareFight',
				component: () => import('../components/devourer/DevourerShareFight.vue')
			},
			{
				path: '/dojo',
				name: 'DojoPage',
				component: DojoPage,
				meta: { auth: true },
				children: [
					{
						path: '/dojo/tournament/:id/:group',
						name: 'DojoTournament',
						component: () => import('../components/dojo/DojoTournament.vue')
					},
					{
						path: '/dojo/tournament/info',
						name: 'TournamentInfo',
						component: () => import('../components/dojo/TournamentInfo.vue')
					},
					{
						path: 'test',
						name: 'DojoTest',
						component: () => import('../components/dojo/DojoTest.vue'),
						meta: { auth: true }
					},
					{
						path: '/dojo/share/:archive',
						name: 'ShareFight',
						component: () => import('../components/dojo/ShareFight.vue')
					},
					{
						path: 'history',
						name: 'DojoHistory',
						component: () => import('../components/dojo/DojoHistory.vue'),
						meta: { auth: true }
					},
					{
						path: '/dojo/challenge',
						name: 'DojoChallenge',
						component: () => import('../components/dojo/DojoChallenge.vue')
					},
					{
						path: '/dojo/ranking',
						name: 'DojoRanking',
						component: () => import('../components/dojo/DojoRanking.vue')
					},
					{
						path: '/dojo/tournaments',
						name: 'TournamentHistory',
						component: () => import('../components/dojo/TournamentHistory.vue')
					}
				]
			},
			{
				path: '/forum',
				name: 'ForumHome',
				component: () => import('../pages/Forum/ForumHomePage.vue'),
				meta: {
					public: true,
					showLeftPanel: false
				}
			},
			{
				path: '/forum/search',
				name: 'ForumSearch',
				component: () => import('../pages/Forum/ForumSearchPage.vue'),
				meta: {
					public: true,
					showLeftPanel: false
				}
			},
			{
				path: '/forum/favorites',
				name: 'ForumFavorites',
				component: () => import('../pages/Forum/ForumFavoritesPage.vue'),
				meta: {
					auth: true,
					showLeftPanel: false
				}
			},
			{
				path: '/forum/:category',
				name: 'ForumCategory',
				component: () => import('../pages/Forum/ForumCategoryPage.vue'),
				meta: {
					public: true,
					showLeftPanel: false
				}
			},
			{
				path: '/forum/topic/:topicId',
				name: 'ForumTopic',
				component: () => import('../pages/Forum/ForumTopicPage.vue'),
				meta: {
					public: true,
					showLeftPanel: false
				}
			},
			{
				path: '/faq',
				name: 'FAQPage',
				component: FAQPage,
				meta: { public: true, showLeftPanel: false }
			},
			{
				path: '/help',
				name: 'HelpPage',
				component: HelpPage,
				meta: { public: true, showLeftPanel: false }
			},
			...(!import.meta.env.VITE_PUBLIC_BETA && !import.meta.env.VITE_OFFICIAL_PRODUCTION
				? ([
						{
							path: '/staff-access',
							name: 'StaffQaAccess',
							component: StaffQaPage,
							meta: { public: true, showLeftPanel: false, rulesExempt: true }
						},
						{
							path: '/admin',
							name: 'Admin',
							component: AdminPage,
							meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] },
							children: [
								{
									path: '/admin/user',
									name: 'AdminUser',
									component: AdminUserPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/dinoz',
									name: 'AdminDinoz',
									component: AdminDinozPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/forcebrut',
									name: 'AdminForcebrut',
									component: AdminForcebrutPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/news',
									name: 'AdminNews',
									component: AdminNewsPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/roadmap',
									name: 'AdminRoadmap',
									component: AdminRoadmapPage,
									meta: {
										auth: true,
										roles: ['ADMIN', 'SUPER_ADMIN']
									}
								},
								{
									path: '/admin/news/create',
									name: 'AdminNewsCreate',
									component: AdminNewsEditPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/news/:id',
									name: 'AdminNewsEdit',
									component: AdminNewsEditPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/jobs',
									name: 'AdminJobs',
									component: AdminJobsPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/logs',
									name: 'AdminLogs',
									component: AdminLogsPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/maintenance',
									name: 'AdminMaintenance',
									component: AdminMaintenancePage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/secrets',
									name: 'AdminSecrets',
									component: AdminSecretsPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/clan',
									name: 'AdminClan',
									component: AdminClanPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/events',
									name: 'AdminEvents',
									component: AdminEventPage,
									meta: { auth: true, roles: ['ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/admin/monster-hunt',
									name: 'AdminMonsterHunt',
									component: AdminMonsterHuntPage,
									meta: {
										auth: true,
										roles: ['ADMIN', 'SUPER_ADMIN']
									}
								},
								{
									path: '/admin/tournament',
									name: 'AdminTournament',
									component: AdminTournamentPage,
									meta: {
										auth: true,
										roles: ['ADMIN', 'SUPER_ADMIN']
									}
								}
							]
						},
						{
							path: '/moderation',
							name: 'Moderation',
							component: ModerationPage,
							meta: { auth: true, roles: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] },
							children: [
								{
									path: '/moderation/user',
									name: 'ModerationUser',
									component: AdminUserPage,
									meta: { auth: true, roles: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/moderation/clan',
									name: 'ModerationClan',
									component: AdminClanPage,
									meta: { auth: true, roles: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/moderation/reports',
									name: 'ModerationReports',
									component: AdminReportsPage,
									meta: { auth: true, roles: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] }
								},
								{
									path: '/moderation/dinoz',
									name: 'ModerationDinoz',
									component: AdminDinozPage,
									meta: { auth: true, roles: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] }
								}
							]
						}
					] as RouteRecord[])
				: [])
		]
	}
];

const router = createRouter({
	history: createWebHistory(),
	// @ts-ignore
	routes,
	scrollBehavior(_to, _from, savedPosition) {
		if (!isMobileViewport()) {
			return savedPosition ?? false;
		}
		return {
			top: 0,
			left: 0,
			behavior: 'auto'
		};
	}
});

// After a new release the page files of the previous one are gone. A tab opened before it
// then fails to download a page: one full load of the address brings the new release in.
const RELOADED_FOR_KEY = 'dinolegado:reloaded-for';
router.onError((error, to) => {
	if (!/dynamically imported module|Importing a module script failed|error loading dynamically/iu.test(String(error))) {
		return;
	}
	try {
		if (sessionStorage.getItem(RELOADED_FOR_KEY) === to.fullPath) return;
		sessionStorage.setItem(RELOADED_FOR_KEY, to.fullPath);
	} catch {
		return;
	}
	window.location.assign(to.fullPath);
});
router.afterEach(() => {
	try {
		sessionStorage.removeItem(RELOADED_FOR_KEY);
	} catch {
		// Without storage there is nothing to clear.
	}
});

let sessionHydrated = false;
let maintenanceStatusCache: boolean | null = null;
let maintenanceStatusFetchedAt = 0;

async function isMaintenanceEnabled() {
	const now = Date.now();
	if (maintenanceStatusCache !== null && now - maintenanceStatusFetchedAt < 10_000) {
		return maintenanceStatusCache;
	}
	const { MaintenanceService } = await import('../services/maintenance.service.js');
	const status = await MaintenanceService.getStatus().catch(() => ({ enabled: false }));
	maintenanceStatusCache = status.enabled;
	maintenanceStatusFetchedAt = now;
	return status.enabled;
}

router.beforeEach(async (to, from) => {
	const user = userStore();
	const dinoz = dinozStore();
	if (isLogoutSessionInProgress()) {
		clearClientSession();
		if (to.meta.auth) {
			return { name: 'HomePage' };
		}
		return true;
	}
	// Helper: hydrate une fois si pas loggé
	const tryHydrate = async (force = false): Promise<boolean> => {
		if (!force && sessionHydrated && user.isLogged) return true;
		const data: UserData | null = await UserService.me({
			silent: true,
			skipAuthRedirect: to.meta.public === true
		}).catch(() => null);
		if (!data || isLogoutSessionInProgress()) {
			clearClientSession();
			return false;
		}
		sessionHydrated = true;
		user.setUser(data);
		dinoz.setDinozList(data.dinoz);

		return true;
	};
	const getRulesRedirect = () => {
		if (!user.mustAcceptGameRules || to.meta.rulesExempt) {
			return null;
		}
		return {
			name: 'RulesPage',
			query: {
				redirect: withoutFightReceiptFragment(to.fullPath, to.hash)
			}
		};
	};
	const isMaintenancePage = to.name === 'MaintenancePage';
	const isHomePage = to.name === 'HomePage';
	const isAdminLoginBypass = isHomePage && to.query.admin === '1';

	if (!isMaintenancePage && !isAdminLoginBypass) {
		const maintenanceEnabled = await isMaintenanceEnabled();
		if (maintenanceEnabled) {
			const ok = await tryHydrate();
			const canBypassMaintenance = ok && (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN');
			if (!canBypassMaintenance) {
				return {
					name: 'MaintenancePage'
				};
			}
		}
	}
	// ✅ Pages publiques
	if (to.meta.public) {
		// si on arrive sur la home publique (ou toute page publique) et que la session est valide,
		// on redirige vers le jeu.
		const ok = await tryHydrate();
		if (ok) {
			const rulesRedirect = getRulesRedirect();
			if (rulesRedirect) {
				return rulesRedirect;
			}
			if (to.name === 'HomePage') {
				return { name: 'NewsPage' };
			}
		}

		return true;
	}
	// ✅ Pages protégées
	if (to.meta.auth) {
		const ok = await tryHydrate();
		if (!ok) {
			user.clearUser();
			return {
				name: 'HomePage',
				query: { returnUrl: withoutFightReceiptFragment(to.fullPath, to.hash) }
			};
		}
		const rulesRedirect = getRulesRedirect();
		if (rulesRedirect) {
			return rulesRedirect;
		}
	}
	// ✅ Roles
	if (to.meta.roles && user.role) {
		const ok = to.meta.roles.some(r => is_granted(r, user.role!));
		if (!ok) return { name: 'NewsPage' };
	}
	// Vue Router can reuse the player when only the route parameters or fragment have changed.
	if (
		from.name === 'FightPage' &&
		to.name === 'FightPage' &&
		hasFightReceiptFragment(to.hash) &&
		(to.hash !== from.hash || to.params.dinozId !== from.params.dinozId)
	)
		return { name: 'FightReceiptPage', hash: to.hash };
	return true;
});

export default router;
