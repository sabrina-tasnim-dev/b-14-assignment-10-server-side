# CaterPro – Backend API

CaterPro is the backend service for the CaterPro Online Catering Service Platform. It provides REST APIs for authentication, users, catering packages, bookings, payments, reviews, manager applications, and dashboard analytics.

## Live API

**Backend:** https://b-14-assignment-10-server-side-4a37.vercel.app/

**Frontend:** https://b-14-assignment-10-client-side.vercel.app/

## Features

- User authentication and authorization with Better Auth.
- JWT-based API authentication.
- Role-based access for customers, catering managers, and administrators.
- User and manager application management.
- Catering category and package management.
- Booking creation and management.
- Booking status and event progress tracking.
- SSLCommerz payment gateway integration.
- Payment validation and transaction management.
- Customer reviews and ratings.
- Image upload support.
- AI assistant API.
- Dashboard statistics and analytics using MongoDB aggregation pipelines.
- CORS configuration and centralized error handling.

## Technologies Used

- Node.js
- Express.js 5
- TypeScript
- MongoDB 7
- Better Auth
- MongoDB Adapter
- JOSE (JWT)
- Multer
- File Type
- CORS
- dotenv

## Installation and Setup

### Prerequisites

- Node.js
- npm
- MongoDB database

### 1. Clone the repository

```bash
git clone YOUR_SERVER_GITHUB_REPOSITORY_URL
```

### 2. Navigate to the project

```bash
cd catering-server-side
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file in the project root.

Configure the following environment variables with your own values:

```env
PORT=5000
MONGODB_URL=your_mongodb_connection_string
FRONTEND_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:5000
BETTER_AUTH_SECRET=your_secret_key
GEMINI_API_KEY=your_gemini_api_key
SSLCOMMERZ_STORE_ID=your_store_id
SSLCOMMERZ_STORE_PASSWORD=your_store_password
SSLCOMMERZ_IS_LIVE=false
```

Never commit `.env` files or expose secret credentials.

### 5. Run the development server

```bash
npm run dev
```

### 6. Build the project

```bash
npm run build
```

### 7. Start the server

```bash
npm start
```

## API Base URL

```text
https://b-14-assignment-10-server-side-4a37.vercel.app/api
```

## Dashboard Analytics

The backend uses MongoDB aggregation pipelines to generate dashboard statistics, including:

- Manager-wise total bookings.
- Monthly revenue.
- Booking status distribution.
- Popular catering packages.
- Platform-wide statistics.
- Completed bookings awaiting payment.

## Project Purpose

The backend provides secure and reliable API services for managing the complete catering booking lifecycle, from package discovery and booking to event completion and payment processing.