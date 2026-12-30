import { MINUTES_PER_DAY } from './core/types';

/**
 * Game calendar. People move through full 24-hour days, but each simulated
 * day is the *typical day of one month*: when it ends, a month has passed and
 * the city's books close on 30 such days. That keeps trips, traffic and
 * electricity hours true to life while a four-year term fits in one sitting.
 */
export const START_YEAR = 2026;
/** April: mild weather, three months before the dry season and eight before the winter peak. */
export const START_MONTH = 3;
export const DAYS_PER_MONTH = 30;

const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Calendar month 0–11 of simulated day `day`. */
export function monthOf(day: number): number {
	return (((START_MONTH + day) % 12) + 12) % 12;
}

export function yearOf(day: number): number {
	return START_YEAR + Math.floor((START_MONTH + day) / 12);
}

export function monthName(day: number, short = false): string {
	const n = NAMES[monthOf(day)];
	return short ? n.slice(0, 3) : n;
}

export function monthLabel(day: number, short = false): string {
	return `${monthName(day, short)} ${yearOf(day)}`;
}

export function dayOfTick(tick: number): number {
	return Math.floor(tick / MINUTES_PER_DAY);
}

/** Middle of the month as a day of the year, for the sun's path. */
export function dayOfYear(day: number): number {
	return Math.round(monthOf(day) * 30.4 + 15);
}

/** Sunrise and sunset in clock hours at Copenhagen's latitude (55.7° N), summer time included. */
export function daylight(day: number): { rise: number; set: number } {
	const n = dayOfYear(day);
	const tilt = -23.44 * Math.cos(((n + 10) / 365) * 2 * Math.PI) * (Math.PI / 180);
	const half = (Math.acos(-Math.tan(55.7 * (Math.PI / 180)) * Math.tan(tilt)) * 12) / Math.PI;
	const noon = monthOf(day) >= 3 && monthOf(day) <= 9 ? 13.2 : 12.2;
	return { rise: noon - half, set: noon + half };
}
