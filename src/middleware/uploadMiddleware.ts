
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";

const allowedTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error("Only JPG, PNG and WEBP images are allowed.")
      );
    }

    callback(null, true);
  },
});

export const uploadImage = {
  single: (fieldName: string) => [
    upload.single(fieldName),
    async (req: any, res: any, next: any) => {
      try {
        if (!req.file) {
          return next();
        }

        const detected = await fileTypeFromBuffer(req.file.buffer);

        if (!detected || !allowedTypes.includes(detected.mime)) {
          return res.status(400).json({
            success: false,
            message: "Invalid image file.",
          });
        }

        req.file.mimetype = detected.mime;
        next();
      } catch (error) {
        next(error);
      }
    },
  ],
};
