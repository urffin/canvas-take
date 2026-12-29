import { createMapArchive } from './lib/source-maps.mjs';

const { archive, maps } = await createMapArchive('.', 'release-assets');
console.log(`Archived ${maps.length} source maps in ${archive}`);
