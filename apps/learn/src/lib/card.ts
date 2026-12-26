import type { FieldKey } from '@susanin/shared';

/** What, When, Where, Why, Who, How. */
export function fieldLabel(key: FieldKey): string {
	return key.charAt(0).toUpperCase() + key.slice(1);
}
