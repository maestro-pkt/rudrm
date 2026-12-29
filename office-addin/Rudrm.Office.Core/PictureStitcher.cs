// Joins a picture's tiles (PNG, with their positions, from rudrm-agent) into one PNG in
// memory. System.Drawing is part of .NET Framework 4.8, so no new dependency. Nothing is
// written to disk. The tiles are already watermarked by the server (per tile, at redeem).
//
// "using (...)" blocks matter here: a Bitmap or Graphics holds Windows drawing memory that .NET's
// garbage collector doesn't see, and the block frees it as soon as it ends.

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
    /// <remarks>Called by: OpenedClip.From() makes them for PictureStitcher.Stitch(); also
    /// CoreTests and Rudrm.Office.Smoke.</remarks>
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
    /// <remarks>Called by: Stitch() makes them; FlatOpc, ProtectedClipForm and PowerPoint's
    /// ClipManager insert them.</remarks>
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
    /// <remarks>Called by: OpenedClip.From(), CoreTests and Rudrm.Office.Smoke.</remarks>
    public static class PictureStitcher
    {
        /// <summary>Longest side accepted, in pixels: a bigger one would be a bad reply, not a real image.</summary>
        private const int MaxSide = 20000;

        /// <summary>
        /// Stitch tiles at their offsets into one PNG of the full bounding size.
        /// </summary>
        /// <param name="tiles">The picture's tiles (PNG + position), any order.</param>
        /// <returns>The whole picture plus its SHA-256 hash.</returns>
        /// <exception cref="ArgumentException">No tiles, a bad position, or an implausibly large picture.</exception>
        /// <remarks>Called by: OpenedClip.From(), CoreTests and Rudrm.Office.Smoke.</remarks>
        public static StitchedPicture Stitch(IList<PictureTile> tiles)
        {
            if (tiles == null || tiles.Count == 0) throw new ArgumentException("picture has no tiles");
            // The picture is as big as its tiles reach.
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
                // 32 bits per pixel: red, green, blue and transparency. 96 dots per inch is what
                // FlatOpc assumes when it works out the size on the page.
                canvas.SetResolution(96f, 96f);
                using (var g = Graphics.FromImage(canvas))
                {
                    foreach (var t in tiles)
                    {
                        using (var ms = new MemoryStream(t.Png, false))
                        using (var tile = Image.FromStream(ms))
                        {
                            // Pixel for pixel. DrawImageUnscaled would go by the resolution the PNG
                            // states (72 dots per inch from the server) and draw it a third too big.
                            g.DrawImage(tile, new Rectangle(t.Left, t.Top, tile.Width, tile.Height),
                                0, 0, tile.Width, tile.Height, GraphicsUnit.Pixel);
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
