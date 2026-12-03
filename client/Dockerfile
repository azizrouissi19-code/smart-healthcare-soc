# Client web : fichiers statiques servis par nginx
FROM nginx:1.27-alpine
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
COPY client/index.html client/app.js client/carte.js client/styles.css client/config.js /usr/share/nginx/html/
COPY client/vendor/ /usr/share/nginx/html/vendor/
EXPOSE 80
