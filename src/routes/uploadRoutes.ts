import { Router } from "express";
import { verifyToken } from "../middleware/authmiddleware.js";
import { uploadImage } from "../middleware/uploadMiddleware.js";
import { uploadToImageBB } from "../services/imageUploadService.js";
import type { Request, Response, NextFunction } from "express";

const router = Router();

router.post(
  "/image",
  verifyToken,
  uploadImage.single("image"),
 async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "Please select an image.",
        });
      }

      const imageUrl = await uploadToImageBB(req.file);

      return res.status(200).json({
        success: true,
        data: { url: imageUrl },
        message: "Image uploaded successfully.",
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;