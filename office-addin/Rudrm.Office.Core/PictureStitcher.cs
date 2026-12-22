// Joins a picture's tiles (PNG, with their positions, from rudrm-agent) into one PNG in
// memory. System.Drawing is part of .NET Framework 4.8, so no new dependency. Nothing is
// written to disk. The tiles are already watermarked by the server (per tile, at redeem).

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Security.Cryptography;

namespace Rudrm.Office
{
    /// <summary>
    /// One server tile of a picture (PNG bytes with its position in the whole
    /// picture), as rudrm-agent hands it over after redeem watermarking.
    /// </summary>
    public sealed class PictureTile
    {
        /// <summary>Left edge in pixels, within the whole picture.</summary>
        public int Left;
        /// <summary>Top edge in pixels, within the whole picture.</summary>
        public int Top;
        /// <summary>Tile width in pixels.</summary>
        public int Width;
        /// <summary>Tile height in pixels.</summary>
        public int Height;
        /// <summary>The tile's PNG bytes (already watermarked per tile by the server).</summary>
        public byte[] Png;
    }

    /// <summary>One whole picture: PNG bytes plus size in pixels.</summary>
    public sealed class StitchedPicture
    {
        /// <summary>The whole picture as one PNG.</summary>
        public byte[] Png;
        /// <summary>Full width in pixels (rightmost tile edge).</summary>
        public int Width;
        /// <summary>Full height in pixels (bottommost tile edge).</summary>
        public int Height;
        /// <summary>SHA-256 of the PNG, hex: lets a lease renewal tell "same picture" cheaply.</summary>
        public string Hash;
    }

    /// <summary>
    /// Joins a picture's server tiles into one in-memory PNG. Nothing touches
    /// the disk; tiles land at whole-pixel offsets with no scaling.
    /// </summary>
    public static class PictureStitcher
    {
        // A picture this big would be a bad reply, not a real image.
        private const int MaxSide = 20000;

        /// <summary>
        /// Stitch tiles at their offsets into one PNG of the full bounding size.
        /// </summary>
        /// <param name="tiles">The picture's tiles (PNG + position), any order.</param>
        /// <returns>The whole picture plus its SHA-256 hash.</returns>
        /// <exception cref="ArgumentException">No tiles, a bad position, or an implausibly large picture.</exception>
        public static StitchedPicture Stitch(IList<PictureTile> tiles)
        {
            if (tiles == null || tiles.Count == 0) throw new ArgumentException("picture has no tiles");
            var width = 0;
            var height = 0;
            foreach (var t in tiles)
            {
                if (t.Left < 0 || t.Top < 0 || t.Width <= 0 || t.Height <= 0) throw new ArgumentException("bad tile position");
                width = Math.Max(width, t.Left + t.Width);
                height = Math.Max(height, t.Top + t.Height);
            }
            if (width > MaxSide || height > MaxSide) throw new ArgumentException("picture too large");

            byte[] png;
            using (var canvas = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            {
                canvas.SetResolution(96f, 96f);
                using (var g = Graphics.FromImage(canvas))
                {
                    foreach (var t in tiles)
                    {
                        using (var ms = new MemoryStream(t.Png, false))
                        using (var tile = Image.FromStream(ms))
                        {
                            // Whole pixels, no scaling.
                            g.DrawImageUnscaled(tile, t.Left, t.Top);
                        }
                    }
                }
                using (var outMs = new MemoryStream())
                {
                    canvas.Save(outMs, ImageFormat.Png);
                    png = outMs.ToArray();
                }
            }

            string hash;
            using (var sha = SHA256.Create())
            {
                hash = BitConverter.ToString(sha.ComputeHash(png)).Replace("-", "");
            }
            return new StitchedPicture { Png = png, Width = width, Height = height, Hash = hash };
        }
    }
}
