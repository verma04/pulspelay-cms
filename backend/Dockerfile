FROM node:alpine
WORKDIR /app
COPY ./package.json ./

RUN yarn install --frozen-lockfile
RUN npm i  typescript g

COPY . .
ENV NODE_ENV=production
CMD ["yarn", "start"]