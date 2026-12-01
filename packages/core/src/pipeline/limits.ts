/**
 * How many of their photos a user can pick for one request: more photos of the same face keep it closer.
 * A model that takes fewer images uses the first ones (each driver trims the list to its limit).
 * This module imports nothing, so pages can show the number without loading the pipeline.
 */
export const MAX_PHOTOS_PER_REQUEST = 6;
