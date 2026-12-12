import type { PublicBrandVariant } from '@dinorpg/core/models/game/publicGameConfig.js';

import anniversaryLogo from '../assets/brand/logo-anniversary.webp';
import christmasLogo from '../assets/brand/logo-christmas-r1.png';
import classicLogo from '../assets/brand/logo-classic.webp';
import halloweenLogo from '../assets/brand/logo-halloween.webp';
import warLogo from '../assets/brand/logo-war.webp';

export const brandLogos: Record<PublicBrandVariant, string> = {
	classic: classicLogo,
	christmas: christmasLogo,
	halloween: halloweenLogo,
	war: warLogo,
	anniversary: anniversaryLogo
};

