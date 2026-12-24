import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export function load({ params }: Parameters<PageLoad>[0]): { section: 'songs' | 'albums' | 'artists' | 'downloads' } {
    const section = params.section;
    if (section !== 'songs' && section !== 'albums' && section !== 'artists' && section !== 'downloads') error(404, 'Library view not found');
    return { section };
}
