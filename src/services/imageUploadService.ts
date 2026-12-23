const IMAGE_API_KEY= process.env.IMAGEBB_API_KEY;

export async function uploadToImageBB(file: Express.Multer.File) {
  if (!IMAGE_API_KEY) {
    throw new Error("IMAGEBB_API_KEY is missing");
  }

  const formData = new FormData();

  formData.append(
    "image",
    new Blob([new Uint8Array(file.buffer)], {
      type: file.mimetype,
    }),
    file.originalname
  );

  const response = await fetch(
    `https://api.imgbb.com/1/upload?key=${IMAGE_API_KEY}`,
    {
      method: "POST",
      body: formData,
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success || !result.data?.url) {
    throw new Error("Image upload failed");
  }

  return result.data.url as string;
}