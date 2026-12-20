import type { Side } from '@susanin/shared';

/** Human-readable label for a Topic's Side, shared by the Section and Topic screens. */
export function sideLabel(side: Side): string {
	switch (side) {
		case 'left':
			return "Passengers' left";
		case 'supplementary':
			return 'Supplementary';
		case 'right':
			return "Passengers' right";
	}
}
