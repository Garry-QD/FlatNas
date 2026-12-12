//go:build !arm

package handlers

import (
	"bytes"
	"fmt"
	"image"

	"github.com/deepteams/webp"
	"golang.org/x/image/draw"
)

func normalizeRasterToWebP(content []byte, contentType string, ext string) ([]byte, string, string, bool, error) {
	switch ext {
	case ".png", ".jpg", ".jpeg":
		// Only normalize static raster formats; keep gif/svg/ico untouched.
	default:
		return content, contentType, ext, false, nil
	}

	img, _, err := image.Decode(bytes.NewReader(content))
	if err != nil {
		return content, contentType, ext, false, err
	}

	if webPQuality < 1 {
		webPQuality = 1
	}
	if webPQuality > 100 {
		webPQuality = 100
	}

	var out bytes.Buffer
	if err := webp.Encode(&out, img, &webp.Options{
		Quality: float32(webPQuality),
	}); err != nil {
		return content, contentType, ext, false, err
	}

	normalized := out.Bytes()
	if len(normalized) == 0 {
		return content, contentType, ext, false, fmt.Errorf("empty webp output")
	}
	return normalized, "image/webp", ".webp", true, nil
}

func resizeRasterToWebPPreview(content []byte, contentType string, ext string, maxSide int) ([]byte, string, string, bool, error) {
	switch ext {
	case ".png", ".jpg", ".jpeg", ".webp":
	default:
		return content, contentType, ext, false, nil
	}

	var (
		img image.Image
		err error
	)
	if ext == ".webp" {
		img, err = webp.Decode(bytes.NewReader(content))
	} else {
		img, _, err = image.Decode(bytes.NewReader(content))
	}
	if err != nil {
		return content, contentType, ext, false, err
	}

	bounds := img.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()
	if w <= 0 || h <= 0 {
		return content, contentType, ext, false, fmt.Errorf("invalid image dimensions")
	}

	targetImg := img
	if maxSide > 0 && (w > maxSide || h > maxSide) {
		var newW, newH int
		if w >= h {
			newW = maxSide
			newH = max(1, h*maxSide/w)
		} else {
			newH = maxSide
			newW = max(1, w*maxSide/h)
		}
		dst := image.NewRGBA(image.Rect(0, 0, newW, newH))
		draw.CatmullRom.Scale(dst, dst.Bounds(), img, bounds, draw.Over, nil)
		targetImg = dst
	}

	q := webPQuality
	if q < 1 {
		q = 1
	}
	if q > 100 {
		q = 100
	}
	var out bytes.Buffer
	if err := webp.Encode(&out, targetImg, &webp.Options{Quality: float32(q)}); err != nil {
		return content, contentType, ext, false, err
	}
	normalized := out.Bytes()
	if len(normalized) == 0 {
		return content, contentType, ext, false, fmt.Errorf("empty webp preview output")
	}
	return normalized, "image/webp", ".webp", true, nil
}
