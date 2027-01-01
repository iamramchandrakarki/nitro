export interface PublicAsset {
  type: string;
  etag: string;
  mtime: string;
  path: string;
  size: number;
  encoding?: string;
  data?: string;
  /** Advertise this representation as a raw compression dictionary. */
  dictionary?: { match: string };
  /**
   * Compressed copies of the file (at `path` with their extension), by encoding.
   *
   * Entries of the build manifest without a plain file only have `type`, `path` and `variants`.
   */
  variants?: Record<string, PublicAssetVariant>;
}

export interface PublicAssetVariant {
  etag: string;
  size: number;
  /** Only set when the asset has no plain file: variants share its `mtime` */
  mtime?: string;
  data?: string;
  /** SHA-256 dictionary hash required by `Available-Dictionary`. */
  dictionary?: { hash: string };
}

export interface AssetMeta {
  type?: string;
  etag?: string;
  mtime?: string;
}
