-- Small sample database created on first start of the bundled MySQL.
-- In the Generator choose "Existing database" → demo_source to reverse-engineer this schema.
CREATE DATABASE IF NOT EXISTS demo_source CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE demo_source;

CREATE TABLE authors (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  country VARCHAR(80)
) ENGINE=InnoDB;

CREATE TABLE books (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  author_id INT UNSIGNED NOT NULL,
  title VARCHAR(200) NOT NULL,
  price DECIMAL(8,2) NOT NULL,
  metadata JSON NULL,
  published_at DATE,
  KEY idx_books_author (author_id),
  CONSTRAINT fk_books_author FOREIGN KEY (author_id) REFERENCES authors(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE readers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE reader_books (
  reader_id INT UNSIGNED NOT NULL,
  book_id INT UNSIGNED NOT NULL,
  rating TINYINT,
  PRIMARY KEY (reader_id, book_id),
  CONSTRAINT fk_rb_reader FOREIGN KEY (reader_id) REFERENCES readers(id) ON DELETE CASCADE,
  CONSTRAINT fk_rb_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT INTO authors (full_name, email, country) VALUES
  ('Ada Lovelace','ada@example.com','United Kingdom'),('Isaac Asimov','isaac@example.com','United States'),('Ursula Le Guin','ursula@example.com','United States');
INSERT INTO books (author_id, title, price, metadata, published_at) VALUES
  (1,'Notes on the Analytical Engine',19.90,'{"pages":120}','1843-01-01'),(2,'Foundation',12.50,'{"pages":255}','1951-06-01'),(3,'The Dispossessed',14.00,'{"pages":387}','1974-05-01');
INSERT INTO readers (full_name, email) VALUES ('Sam Reader','sam@example.com'),('Alex Page','alex@example.com');
INSERT INTO reader_books VALUES (1,1,5),(1,2,4),(2,3,5);
