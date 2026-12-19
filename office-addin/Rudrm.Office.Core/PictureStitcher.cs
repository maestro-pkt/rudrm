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
    public sealed class PictureTile
    {
        public int Left;
        public int Top;
        public int Width;
        public int Height;
        public byte[] Png;
    }

    /// <summary>One whole picture: PNG bytes plus size in pixels.</summary>
    public sealed class StitchedPicture
    {
        public byte[] Png;
        public int Width;
        public int Height;
        /// <summary>SHA-256 of the PNG, hex: lets a lease renewal tell "same picture" cheaply.</summary>
        public string Hash;
    }

    public static class PictureStitcher
    {
        // A picture this big would be a bad reply, not a real image.
        private const int MaxSide = 20000;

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
