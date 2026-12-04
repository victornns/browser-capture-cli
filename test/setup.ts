import sharp from 'sharp';

// Sharp keeps files it has read open in its cache. On Windows an open file cannot be deleted, so
// the temporary directories of the tests could not be removed (EPERM).
sharp.cache(false);
